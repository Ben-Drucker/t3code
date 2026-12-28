import { useEffect, useRef, useState, type ComponentProps, type SyntheticEvent } from "react";
import { isHeicImageFile } from "../../lib/imageCompression";
import { useDisplayScale } from "../../hooks/useDisplayScale";

type AttachmentImageProps = ComponentProps<"img"> & {
  name: string;
  mimeType?: string | undefined;
  allowLargeFile?: boolean;
  onDecodeError?: (cause: unknown) => void;
  nativeDensity?: boolean;
  inlineMaxHeight?: string;
  intrinsicSize?: { width: number; height: number } | undefined;
};

// Keep import expressions outside hooks until React Compiler supports them.
const loadImageDecoder = () => import("../files/decodeImagePreview");

export function AttachmentImage({
  name,
  mimeType,
  allowLargeFile = false,
  onDecodeError,
  nativeDensity = false,
  inlineMaxHeight = "30rem",
  intrinsicSize,
  ...props
}: AttachmentImageProps) {
  const scale = useDisplayScale();
  const [intrinsic, setIntrinsic] = useState<{
    src: string | undefined;
    width: number;
    height: number;
  }>();
  const onLoad = props.onLoad;
  const measured = intrinsicSize ?? (intrinsic?.src === props.src ? intrinsic : undefined);
  const heightBound = props.style?.maxHeight ?? inlineMaxHeight;
  const heightCss = typeof heightBound === "number" ? `${heightBound}px` : heightBound;
  const widthBound = props.style?.maxWidth ?? "100%";
  const widthCss = typeof widthBound === "number" ? `${widthBound}px` : widthBound;
  const imageProps = nativeDensity
    ? {
        ...props,
        onLoad: (event: SyntheticEvent<HTMLImageElement>) => {
          setIntrinsic({
            src: props.src,
            width: event.currentTarget.naturalWidth,
            height: event.currentTarget.naturalHeight,
          });
          onLoad?.(event);
        },
        style: {
          ...props.style,
          ...(measured && measured.width > 0 && measured.height > 0
            ? {
                width: measured.width / scale,
                height: "auto",
                aspectRatio: `${measured.width}/${measured.height}`,
                maxWidth: `min(${widthCss}, calc(${heightCss} * ${measured.width / measured.height}))`,
                maxHeight: heightBound,
                objectFit: "contain" as const,
              }
            : {}),
        },
      }
    : props;
  const fallback =
    isHeicImageFile({ name, type: mimeType ?? "" }) ||
    /\.tiff?$/i.test(name) ||
    /^image\/tiff$/i.test(mimeType ?? "");
  return fallback ? (
    <DecodedImage
      key={JSON.stringify([props.src, allowLargeFile])}
      {...imageProps}
      name={name}
      mimeType={mimeType}
      allowLargeFile={allowLargeFile}
      {...(onDecodeError ? { onDecodeError } : {})}
    />
  ) : (
    <img {...imageProps} />
  );
}

type DecodeAttempt = { readonly controller: AbortController; objectUrl?: string };

function DecodedImage({
  name,
  mimeType,
  src,
  onError,
  allowLargeFile,
  onDecodeError,
  ...props
}: AttachmentImageProps) {
  const [previewUrl, setPreviewUrl] = useState<string>();
  // One decode per mount; the parent keys this component by src.
  const decodeRef = useRef<DecodeAttempt | null>(null);

  // The browser cannot show HEIC or TIFF itself, so its load error starts the decode.
  const decode = (event: SyntheticEvent<HTMLImageElement>) => {
    if (decodeRef.current !== null || !src) return onError?.(event);
    const attempt: DecodeAttempt = { controller: new AbortController() };
    decodeRef.current = attempt;
    const { signal } = attempt.controller;
    void loadImageDecoder()
      .then(async ({ decodeImagePreview }) => {
        if (signal.aborted) return;
        const blob = await decodeImagePreview(
          src,
          /\.hei[cf]$/i.test(name) || /^image\/hei[cf]$/i.test(mimeType ?? ""),
          signal,
          allowLargeFile,
        );
        if (signal.aborted) return;
        attempt.objectUrl = URL.createObjectURL(blob);
        setPreviewUrl(attempt.objectUrl);
      })
      .catch((cause: unknown) => {
        if (signal.aborted) return;
        if (onDecodeError) onDecodeError(cause);
        else onError?.(event);
      });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the async decode and its blob URL live as long as this component
  useEffect(
    () => () => {
      const attempt = decodeRef.current;
      if (attempt === null) return;
      attempt.controller.abort();
      if (attempt.objectUrl) URL.revokeObjectURL(attempt.objectUrl);
    },
    [],
  );

  return <img {...props} src={previewUrl ?? src} onError={decode} />;
}
