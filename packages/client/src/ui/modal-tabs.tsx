import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import "./modal-tabs.css";

/** Applied to the modal box (`<Modal className>`) to get the tabbed layout's palette, size, and spacing. */
export const TABBED_MODAL_CLASS = "tabbed-modal";

export interface ModalTab<T extends string> {
  id: T;
  label: string;
}

const PANEL_FADE_MS = 150;

function prefersMotion(): boolean {
  return !(
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true
  );
}

export interface ModalTabsState<T extends string> {
  active: T;
  /** The panel fading out after a switch, or null once the fade has finished. */
  leaving: T | null;
  /** Switch tabs, cross-fading the panels unless `animate` is false or the user prefers reduced motion. */
  select(next: T, animate?: boolean): void;
}

export function useModalTabs<T extends string>(initial: T): ModalTabsState<T> {
  const [active, setActive] = useState<T>(initial);
  const [leaving, setLeaving] = useState<T | null>(null);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  useEffect(() => () => clearTimeout(leaveTimer.current), []);
  const select = (next: T, animate = true): void => {
    if (next === active) return;
    clearTimeout(leaveTimer.current);
    if (animate && prefersMotion()) {
      setLeaving(active);
      leaveTimer.current = setTimeout(() => setLeaving(null), PANEL_FADE_MS);
    } else {
      setLeaving(null);
    }
    setActive(next);
  };
  return { active, leaving, select };
}

/**
 * The vertical tab list. One background slides to the active tab rather than being redrawn per item;
 * with no active tab (`active` null) it is hidden. Only tabs whose panel is in the DOM point at it
 * (`aria-controls`): every tab when the panels are kept mounted, otherwise just the active one.
 */
export function ModalTabNav<T extends string>({
  tabs,
  active,
  idPrefix,
  panelsKeptMounted = false,
  onSelect,
}: {
  tabs: readonly ModalTab<T>[];
  active: T | null;
  idPrefix: string;
  panelsKeptMounted?: boolean;
  onSelect(id: T): void;
}) {
  const activeIndex = tabs.findIndex((tab) => tab.id === active);
  return (
    <div
      className="modal-nav modal-tab-nav"
      role="tablist"
      aria-orientation="vertical"
    >
      <span
        className="modal-tab-indicator"
        aria-hidden="true"
        hidden={activeIndex < 0}
        style={
          { "--modal-tab-index": Math.max(activeIndex, 0) } as CSSProperties
        }
      />
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          id={`${idPrefix}-tab-${tab.id}`}
          aria-selected={tab.id === active}
          aria-controls={
            panelsKeptMounted || tab.id === active
              ? `${idPrefix}-panel-${tab.id}`
              : undefined
          }
          className={`modal-nav-item${tab.id === active ? " is-active" : ""}`}
          onClick={() => onSelect(tab.id)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}

/**
 * A scrolling page headed by `title`. As a tab's panel (`tab` set) it shows while that tab is active
 * and fades out while it is leaving; otherwise it is always shown. Hidden panels stay mounted only
 * with `keepMounted`, so their state survives a switch.
 */
export function ModalTabPanel<T extends string>({
  title,
  tab,
  keepMounted = false,
  children,
}: {
  title: ReactNode;
  tab?: { id: T; state: ModalTabsState<T>; idPrefix: string };
  keepMounted?: boolean;
  children: ReactNode;
}) {
  const titleId = useId();
  const isActive = tab === undefined || tab.state.active === tab.id;
  const isLeaving =
    tab !== undefined && !isActive && tab.state.leaving === tab.id;
  const isEntering =
    tab !== undefined && isActive && tab.state.leaving !== null;
  if (!isActive && !isLeaving && !keepMounted) return null;
  const tabPanelProps =
    tab === undefined
      ? { role: "region", "aria-labelledby": titleId }
      : {
          role: "tabpanel",
          id: `${tab.idPrefix}-panel-${tab.id}`,
          "aria-labelledby": `${tab.idPrefix}-tab-${tab.id}`,
        };
  return (
    <div
      {...tabPanelProps}
      className={`modal-body scrollbar-persistent modal-tab-panel${isLeaving ? " is-leaving" : ""}${isEntering ? " is-entering" : ""}`}
      aria-hidden={isLeaving ? true : undefined}
      inert={isLeaving}
      hidden={!isActive && !isLeaving}
    >
      <h3 id={titleId} className="modal-page-title">
        {title}
      </h3>
      {children}
    </div>
  );
}

/** A heading in the left column and its content in the right. */
export function ModalSection({
  heading,
  className,
  children,
}: {
  heading: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      className={className ? `modal-section ${className}` : "modal-section"}
      aria-labelledby={headingId}
    >
      <h4 id={headingId} className="modal-section-heading">
        {heading}
      </h4>
      <div className="modal-section-body">{children}</div>
    </section>
  );
}
