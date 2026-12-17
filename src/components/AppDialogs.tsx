// The window for DLWAY's own dialogs (application/ui/appDialogs.ts): messages, questions and short text entries, in DLWAY's look,
// one at a time.
import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { currentDialog, settleDialog, subscribeDialogs } from '../application/ui/appDialogs';

const ICON: Record<string, string> = { info: 'info', warning: 'warning', error: 'error' };

export function AppDialogs() {
    const dialog = useSyncExternalStore(subscribeDialogs, currentDialog, currentDialog);
    const [value, setValue] = useState('');
    const input = useRef<HTMLInputElement>(null);
    const ok = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        if (!dialog) return;
        if (dialog.type === 'prompt') {
            setValue(dialog.defaultValue);
            requestAnimationFrame(() => {
                input.current?.focus();
                input.current?.select();
            });
        } else requestAnimationFrame(() => ok.current?.focus());
    }, [dialog]);

    if (!dialog) return null;
    const cancel = () => settleDialog(dialog.id, dialog.type === 'confirm' ? false : null);
    const accept = () => settleDialog(dialog.id, dialog.type === 'prompt' ? value : true);
    const kind = dialog.type === 'prompt' ? 'info' : dialog.kind;

    return (
        <div
            className="ollama-wizard-overlay app-dialog-overlay"
            role={dialog.type === 'message' ? 'alertdialog' : 'dialog'}
            aria-modal="true"
            aria-labelledby={`app-dialog-${dialog.id}`}
            onKeyDown={(e) => {
                if (e.key === 'Escape') {
                    e.stopPropagation();
                    cancel();
                }
            }}
            onClick={(e) => e.target === e.currentTarget && cancel()}
        >
            <div className={`ollama-wizard-card app-dialog app-dialog-${kind}`}>
                <header className="ollama-wizard-header app-dialog-header">
                    <i className={`codicon codicon-${ICON[kind]}`} aria-hidden />
                    <h2 id={`app-dialog-${dialog.id}`}>{dialog.title}</h2>
                </header>
                <form
                    className="ollama-wizard-body"
                    onSubmit={(e) => {
                        e.preventDefault();
                        accept();
                    }}
                >
                    {dialog.message && <p className="ollama-wizard-sub app-dialog-message">{dialog.message}</p>}
                    {dialog.type === 'prompt' && (
                        <input
                            ref={input}
                            className="app-dialog-input"
                            value={value}
                            placeholder={dialog.placeholder}
                            aria-label={dialog.label ?? dialog.title}
                            onChange={(e) => setValue(e.target.value)}
                        />
                    )}
                    <div className="ollama-wizard-actions">
                        {dialog.type !== 'message' && (
                            <button type="button" className="ollama-wizard-ghost" onClick={cancel}>
                                {dialog.type === 'confirm' ? dialog.cancelLabel : 'Cancel'}
                            </button>
                        )}
                        <button ref={ok} type="submit" className="ollama-wizard-primary">
                            {dialog.okLabel}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}
