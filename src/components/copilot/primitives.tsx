// Small building blocks shared by the chat panel.
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export const Icon: React.FC<{ name: string; className?: string; title?: string; spin?: boolean }> = ({ name, className, title, spin }) => (
    <i className={`codicon codicon-${name}${spin ? ' cx-spin' : ''}${className ? ' ' + className : ''}`} title={title} aria-hidden={title ? undefined : true} />
);

export const IconButton: React.FC<{
    icon: string;
    label: string;
    onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void;
    className?: string;
    disabled?: boolean;
    active?: boolean;
    buttonRef?: React.Ref<HTMLButtonElement>;
    spin?: boolean;
    expanded?: boolean;
}> = ({ icon, label, onClick, className, disabled, active, buttonRef, spin, expanded }) => (
    <button
        ref={buttonRef}
        type="button"
        className={`cx-icon-btn${active ? ' is-on' : ''}${className ? ' ' + className : ''}`}
        onClick={onClick}
        disabled={disabled}
        title={label}
        aria-label={label}
        aria-pressed={active === undefined ? undefined : active}
        aria-expanded={expanded}
    >
        <Icon name={icon} spin={spin} />
    </button>
);

export const Switch: React.FC<{ on: boolean }> = ({ on }) => <span className={`cx-switch${on ? ' is-on' : ''}`} aria-hidden />;

/** Render `code` spans for backtick segments in tool titles. */
export const InlineCodeText: React.FC<{ text: string }> = ({ text }) => {
    const parts = text.split('`');
    return <>{parts.map((p, i) => (i % 2 === 1 ? <code key={i}>{p}</code> : <React.Fragment key={i}>{p}</React.Fragment>))}</>;
};

export type FlyoutPlacement = 'below-start' | 'below-end' | 'above-start' | 'above-end';

interface FlyoutProps {
    open: boolean;
    onClose: () => void;
    anchorRef: React.RefObject<HTMLElement | null>;
    placement?: FlyoutPlacement;
    /** Pixel width, or 'anchor' to match the anchor element. */
    width?: number | 'anchor';
    role?: 'menu' | 'dialog' | 'listbox';
    label: string;
    className?: string;
    children: React.ReactNode;
    /** Keep open when clicking inside these elements (e.g. the composer textarea). */
    ignoreRefs?: React.RefObject<HTMLElement | null>[];
    /** Place above/below this element instead of the anchor (horizontal alignment still follows the anchor). */
    edgeRef?: React.RefObject<HTMLElement | null>;
}

/**
 * Anchored overlay rendered in a portal (so it escapes the panel's overflow)
 * and closed on outside click or Escape.
 */
export const Flyout: React.FC<FlyoutProps> = ({ open, onClose, anchorRef, placement = 'below-start', width, role = 'dialog', label, className, children, ignoreRefs, edgeRef }) => {
    const ref = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState<React.CSSProperties>({ visibility: 'hidden' });

    const place = useCallback(() => {
        const anchor = anchorRef.current;
        const el = ref.current;
        if (!anchor || !el) return;
        const a = anchor.getBoundingClientRect();
        const edge = edgeRef?.current?.getBoundingClientRect() ?? a;
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const w = width === 'anchor' ? a.width : (width ?? el.offsetWidth);
        const margin = 6;
        let left = placement.endsWith('end') ? a.right - w : a.left;
        left = Math.max(margin, Math.min(left, vw - w - margin));
        const style: React.CSSProperties = { left, width: w };
        if (placement.startsWith('below')) {
            style.top = edge.bottom + 4;
            style.maxHeight = Math.min(520, Math.max(160, vh - edge.bottom - 16));
        } else {
            style.bottom = vh - edge.top + 4;
            style.maxHeight = Math.min(520, Math.max(160, edge.top - 16));
        }
        setPos(style);
    }, [anchorRef, edgeRef, placement, width]);

    useLayoutEffect(() => {
        if (!open) return;
        place();
        window.addEventListener('resize', place);
        return () => window.removeEventListener('resize', place);
    }, [open, place]);

    useEffect(() => {
        if (!open) return;
        const onDown = (e: MouseEvent) => {
            const t = e.target as Node;
            if (ref.current?.contains(t) || anchorRef.current?.contains(t)) return;
            if (ignoreRefs?.some((r) => r.current?.contains(t))) return;
            onClose();
        };
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') { e.stopPropagation(); onClose(); anchorRef.current?.focus?.(); }
        };
        document.addEventListener('mousedown', onDown, true);
        document.addEventListener('keydown', onKey, true);
        return () => {
            document.removeEventListener('mousedown', onDown, true);
            document.removeEventListener('keydown', onKey, true);
        };
    }, [open, onClose, anchorRef, ignoreRefs]);

    if (!open) return null;
    return createPortal(
        <div ref={ref} className={`cx-scope cx-flyout${className ? ' ' + className : ''}`} style={pos} role={role} aria-label={label}>
            {children}
        </div>,
        document.body,
    );
};

/** Toggle state + anchor ref for a button that opens a flyout. */
export function useFlyout<T extends HTMLElement = HTMLButtonElement>() {
    const anchorRef = useRef<T>(null);
    const [open, setOpen] = useState(false);
    const close = useCallback(() => setOpen(false), []);
    const toggle = useCallback(() => setOpen((v) => !v), []);
    return { anchorRef, open, setOpen, close, toggle };
}

/** Persisted boolean UI preference. */
export function useStoredFlag(key: string, fallback: boolean): [boolean, (v: boolean) => void] {
    const [value, setValue] = useState<boolean>(() => {
        try {
            const raw = localStorage.getItem(key);
            return raw == null ? fallback : raw === '1';
        } catch { return fallback; }
    });
    const set = useCallback((v: boolean) => {
        setValue(v);
        try { localStorage.setItem(key, v ? '1' : '0'); } catch { /* */ }
    }, [key]);
    return [value, set];
}

export function useStoredString(key: string, fallback: string): [string, (v: string) => void] {
    const [value, setValue] = useState<string>(() => {
        try { return localStorage.getItem(key) || fallback; } catch { return fallback; }
    });
    const set = useCallback((v: string) => {
        setValue(v);
        try { localStorage.setItem(key, v); } catch { /* */ }
    }, [key]);
    return [value, set];
}
