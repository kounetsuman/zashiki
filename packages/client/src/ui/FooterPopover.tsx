import { type ReactNode, useEffect, useRef } from "react";

import "./FooterPopover.css";

export interface FooterPopoverTab<T extends string> {
  id: T;
  label: string;
  count: number;
}

export interface FooterPopoverProps<T extends string> {
  /** Material Symbols glyph shown before the title. */
  icon: string;
  title: string;
  closeLabel: string;
  /** Shown at the end of the header, before the close button. */
  headerDetail?: ReactNode;
  /** Without tabs the popover shows only its title and contents. */
  tabs?: readonly FooterPopoverTab<T>[];
  tab?: T;
  onTab?(tab: T): void;
  onClose(): void;
  children: ReactNode;
}

/**
 * A popover over the session footer, tabbed or not, laid over the terminal without taking it over: no
 * backdrop, no focus trap, and Escape closes it only while focus is inside. It takes focus when it
 * opens and when clicked, because the macOS WebView does not focus a button that is clicked.
 */
export function FooterPopover<T extends string>({
  icon,
  title,
  closeLabel,
  headerDetail,
  tabs,
  tab,
  onTab,
  onClose,
  children,
}: FooterPopoverProps<T>) {
  const root = useRef<HTMLElement>(null);

  useEffect(() => {
    root.current?.focus();
  }, []);

  return (
    <section
      className="footer-popover"
      role="dialog"
      aria-label={title}
      ref={root}
      tabIndex={-1}
      onMouseDown={(e) => {
        if (e.currentTarget.contains(document.activeElement)) return;
        e.preventDefault();
        e.currentTarget.focus();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        onClose();
      }}
    >
      <header className="fp-header">
        <span
          className="material-symbols-outlined fp-header-icon"
          aria-hidden="true"
        >
          {icon}
        </span>
        <h2 className="fp-title">{title}</h2>
        {headerDetail}
        <button
          type="button"
          className="fp-icon-button"
          aria-label={closeLabel}
          onClick={onClose}
        >
          <span className="material-symbols-outlined" aria-hidden="true">
            close
          </span>
        </button>
      </header>

      {tabs === undefined ? (
        <div className="fp-divider" />
      ) : (
        <div className="fp-tabs" role="tablist">
          {tabs.map((each) => (
            <button
              key={each.id}
              type="button"
              role="tab"
              className="fp-tab"
              aria-selected={each.id === tab}
              onClick={() => onTab?.(each.id)}
            >
              {each.label}
              <span className="fp-count">{each.count}</span>
            </button>
          ))}
        </div>
      )}

      {children}
    </section>
  );
}
