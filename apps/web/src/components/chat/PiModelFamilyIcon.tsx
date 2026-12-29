/* oxlint-disable shadcn/no-raw-colors -- model-family marks keep their official brand colors */
import type { ComponentType, SVGProps } from "react";
import { piModelFamilyMarks } from "@t3tools/shared/piModelFamilyMarks";

import { cn } from "~/lib/utils";
import { piModelMaker } from "./piModelMaker";

type FamilyIconProps = SVGProps<SVGSVGElement>;

const SubQFamilyIcon = ({ className, ...props }: FamilyIconProps) => (
  <svg {...props} viewBox="0 0 48 48" className={cn("block", className)} aria-hidden>
    <rect width="16" height="16" fill="#FFE237" />
    <rect x="16" y="16" width="16" height="16" fill="#999489" />
    <rect x="32" width="16" height="16" fill="#EB521E" />
    <rect y="32" width="16" height="16" fill="#3F7D31" />
    <rect x="32" y="32" width="16" height="16" fill="#0834BC" />
  </svg>
);

const KimiFamilyIcon = ({ className, ...props }: FamilyIconProps) => (
  <svg {...props} viewBox="0 0 24 24" className={cn("block", className)} aria-hidden>
    {piModelFamilyMarks.kimi.paths.map(({ d, fill }) => (
      <path key={d} d={d} fill={fill ?? "currentColor"} />
    ))}
  </svg>
);

const GlmFamilyIcon = ({ className, ...props }: FamilyIconProps) => (
  <svg {...props} viewBox="0 0 24 24" className={cn("block fill-current", className)} aria-hidden>
    {piModelFamilyMarks.glm.paths.map(({ d }) => (
      <path key={d} d={d} fillRule="evenodd" />
    ))}
  </svg>
);

const OpenRouterFamilyIcon = ({ className, ...props }: FamilyIconProps) => (
  <svg {...props} viewBox="0 0 24 24" className={cn("block", className)} aria-hidden>
    <path
      d="M18.654 3.87a5.087 5.087 0 110 10.174L23.7 19.09c.64.641.187 1.737-.72 1.737H8.48a8.479 8.479 0 010-16.958h10.175zM8.479 7.26a5.087 5.087 0 100 10.176 5.087 5.087 0 000-10.175z"
      fill="#C8FF00"
    />
  </svg>
);

/**
 * The model-family mark a Pi backend's models belong to. Pi exposes several
 * upstream catalogs as sub-providers, so the composer and picker can name the
 * family while the Pi mark stays in the corner.
 */
const FAMILY_BY_SUB_PROVIDER_PREFIX: ReadonlyArray<
  readonly [string, ComponentType<FamilyIconProps>]
> = [
  ["subq", SubQFamilyIcon],
  ["kimi", KimiFamilyIcon],
  ["zai", GlmFamilyIcon],
  ["glm", GlmFamilyIcon],
  ["openrouter", OpenRouterFamilyIcon],
];

const MAKER_ICON_URLS = import.meta.glob<string>("../../assets/model-makers/*.svg", {
  eager: true,
  query: "?url",
  import: "default",
});

/** One component per logo file. Single-color marks are masked so they follow the text color. */
const FILE_ICONS = new Map<string, ComponentType<FamilyIconProps>>(
  Object.entries(MAKER_ICON_URLS).map(([path, url]) => {
    const name = path.slice(path.lastIndexOf("/") + 1, -".svg".length);
    const mask = `url("${url}") center / contain no-repeat`;
    const Icon = ({ className }: FamilyIconProps) =>
      name.endsWith("-color") ? (
        <img src={url} alt="" className={cn("block", className)} />
      ) : (
        <span aria-hidden className={cn("block bg-current", className)} style={{ mask }} />
      );
    return [name, Icon] as const;
  }),
);

const DRAWN_ICONS: Readonly<Record<string, ComponentType<FamilyIconProps>>> = {
  subq: SubQFamilyIcon,
  kimi: KimiFamilyIcon,
  glm: GlmFamilyIcon,
};

/**
 * The mark of the model's maker, else of the Pi sub-provider serving it. Null for neither,
 * such as Pi's own default model.
 */
export function PiFamilyMarkIcon({
  family,
  className,
  ...props
}: FamilyIconProps & { readonly family: "glm" | "kimi" }) {
  return family === "glm" ? (
    <GlmFamilyIcon className={className} {...props} />
  ) : (
    <KimiFamilyIcon className={className} {...props} />
  );
}

export function piModelFamily(
  subProvider: string | undefined,
  slug?: string,
): ComponentType<FamilyIconProps> | null {
  const maker = slug === undefined ? null : piModelMaker(slug);
  const byMaker = maker === null ? undefined : (DRAWN_ICONS[maker] ?? FILE_ICONS.get(maker));
  if (byMaker) return byMaker;
  const name = subProvider?.trim().toLowerCase();
  if (!name) return null;
  const match = FAMILY_BY_SUB_PROVIDER_PREFIX.find(([prefix]) => name.startsWith(prefix));
  return match?.[1] ?? null;
}
