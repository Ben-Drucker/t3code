import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  ChevronRightIcon,
  CircleAlertIcon,
  CircleDashedIcon,
  MessageCircleQuestionIcon,
  ShieldQuestionIcon,
} from "lucide-react";
import { memo, type KeyboardEvent, type MouseEvent } from "react";

import { cn } from "~/lib/utils";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { useThreadShell } from "../../state/entities";
import type { SidebarThreadSummary } from "../../types";
import {
  resolveSidebarThreadStatus,
  rollUpSidebarThreadStatus,
  type SidebarThreadStatus,
} from "../Sidebar.logic";

const CHILD_INDENT_REM = 0.875;
// Where the first connector line runs, under the parent row's leading icon.
const CONNECTOR_START_REM = 1.125;
// One opaque color, so segments that meet or overlap cannot darken each other.
const CONNECTOR_CLASS = "pointer-events-none absolute border-(--sidebar-tree-line)";
// Reaches across the 1px gap between sibling rows, so a trunk runs unbroken from row to row.
const TRUNK_CLASS = `${CONNECTOR_CLASS} top-0 -bottom-px border-s`;
// The elbow: a 1px vertical border and a 1px bottom border joined by a rounded corner, from the
// row top to the row midline. Its width, height, and radius are the only place the geometry lives.
const ELBOW_CLASS = `${CONNECTOR_CLASS} top-0 h-1/2 border-s border-b`;
const ELBOW_WIDTH_REM = CHILD_INDENT_REM - 0.125;
const ELBOW_RADIUS_REM = 0.375;
// The continuation is a bare 1px `border-s` box at the elbow's own left offset, so the two share
// one pixel column. It starts where the elbow's border leaves the vertical (midline minus
// radius), so nothing is drawn twice alongside the curve, and runs through the row gap.
const CONTINUATION_CLASS = `${CONNECTOR_CLASS} -bottom-px border-s`;
const CONTINUATION_TOP = `calc(50% - ${ELBOW_RADIUS_REM}rem)`;

/**
 * The tree lines beside a nested row: ancestor trunks, this level's trunk when siblings follow,
 * and the branch into the row. Every branch is the same curved elbow ending at the row midline;
 * a row with later siblings also continues the trunk from where the elbow's curve begins.
 * Lengths are whole pixels at the default font size so edges stay crisp at fractional DPRs.
 */
function SidebarChildConnectors(props: {
  depth: number;
  isLast: boolean;
  continuingLevels: readonly boolean[];
}) {
  const columnX = (level: number) => `${CONNECTOR_START_REM + (level - 1) * CHILD_INDENT_REM}rem`;
  return (
    <>
      {props.continuingLevels.flatMap((continues, index) =>
        continues
          ? [
              <span
                key={`level-${index + 1}`}
                aria-hidden
                className={TRUNK_CLASS}
                style={{ insetInlineStart: columnX(index + 1) }}
              />,
            ]
          : [],
      )}
      <span
        aria-hidden
        className={ELBOW_CLASS}
        style={{
          insetInlineStart: columnX(props.depth),
          width: `${ELBOW_WIDTH_REM}rem`,
          borderEndStartRadius: `${ELBOW_RADIUS_REM}rem`,
        }}
      />
      {props.isLast ? null : (
        <span
          aria-hidden
          className={CONTINUATION_CLASS}
          style={{ insetInlineStart: columnX(props.depth), top: CONTINUATION_TOP }}
        />
      )}
    </>
  );
}

/** The chevron that folds a row's nested children; shared by top-level and child rows. */
export function SidebarChildToggle(props: {
  expanded: boolean;
  threadKey: string;
  onToggle: (threadKey: string) => void;
}) {
  return (
    <button
      type="button"
      aria-label={props.expanded ? "Collapse subagents" : "Expand subagents"}
      aria-expanded={props.expanded}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        props.onToggle(props.threadKey);
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-sidebar-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <ChevronRightIcon
        aria-hidden
        className={cn(
          "size-3 transition-transform motion-reduce:transition-none",
          props.expanded && "rotate-90",
        )}
      />
    </button>
  );
}

const STATUS_GLYPHS: Partial<
  Record<SidebarThreadStatus, { label: string; Icon: typeof CircleDashedIcon; className: string }>
> = {
  preparing: { label: "Setting up", Icon: CircleDashedIcon, className: "text-info-foreground" },
  working: { label: "Working", Icon: CircleDashedIcon, className: "text-info-foreground" },
  approval: { label: "Approval", Icon: ShieldQuestionIcon, className: "text-warning-foreground" },
  input: {
    label: "Input",
    Icon: MessageCircleQuestionIcon,
    className: "text-indigo-600 dark:text-indigo-300",
  },
  failed: { label: "Failed", Icon: CircleAlertIcon, className: "text-error-foreground" },
  limited: { label: "Limited", Icon: CircleAlertIcon, className: "text-warning-foreground" },
};

/** A subagent or side chat nested under its parent row. */
export const SidebarChildThreadRow = memo(function SidebarChildThreadRow(props: {
  thread: SidebarThreadSummary;
  depth: number;
  isLast: boolean;
  continuingLevels: readonly boolean[];
  // Null when the row has no children of its own.
  expanded: boolean | null;
  descendantStatus: SidebarThreadStatus | null;
  isActive: boolean;
  onActivate: (threadRef: ScopedThreadRef) => void;
  onToggle: (threadKey: string) => void;
  onContextMenu: (
    threadRef: ScopedThreadRef,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
}) {
  const threadRef = scopeThreadRef(props.thread.environmentId, props.thread.id);
  const threadKey = scopedThreadKey(threadRef);
  const thread = useThreadShell(threadRef) ?? props.thread;
  const status = rollUpSidebarThreadStatus(
    resolveSidebarThreadStatus(thread),
    props.descendantStatus === null ? [] : [props.descendantStatus],
  );
  const glyph = STATUS_GLYPHS[status];
  const activate = () => props.onActivate(threadRef);
  return (
    <li
      className="relative list-none"
      style={{ paddingInlineStart: `${props.depth * CHILD_INDENT_REM}rem` }}
    >
      <SidebarChildConnectors
        depth={props.depth}
        isLast={props.isLast}
        continuingLevels={props.continuingLevels}
      />
      <div
        role="button"
        tabIndex={0}
        data-testid="sidebar-row-child"
        aria-label={[thread.title, glyph?.label].filter(Boolean).join(", ")}
        aria-current={props.isActive ? "page" : undefined}
        className={cn(
          "flex h-8 w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-sm outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          props.isActive
            ? "bg-sidebar-row-active text-sidebar-foreground"
            : "text-secondary-label hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
        )}
        onClick={(event: MouseEvent) => {
          event.preventDefault();
          activate();
        }}
        onContextMenu={(event: MouseEvent) => {
          event.preventDefault();
          props.onContextMenu(
            threadRef,
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
        }}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.target !== event.currentTarget) return;
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          activate();
        }}
      >
        {props.expanded === null ? (
          <span aria-hidden className="size-4 shrink-0" />
        ) : (
          <SidebarChildToggle
            expanded={props.expanded}
            threadKey={threadKey}
            onToggle={props.onToggle}
          />
        )}
        <span className="min-w-0 flex-1 truncate">{thread.title}</span>
        {glyph ? (
          <glyph.Icon aria-hidden className={cn("size-3.5 shrink-0", glyph.className)} />
        ) : null}
      </div>
    </li>
  );
});
