// Assistant prose: GitHub-flavoured markdown with actionable code blocks.
import React, { memo, useCallback, useMemo, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useStore } from '../../store';
import { looksLikeToolPayload, parseFenceInfo } from '../../domain/chat/codeFence';
import { basename } from '../../domain/chat/chatFormat';
import { applyCodeToFile } from '../../infrastructure/chat/chatPanelGateway';
import { showToast } from '../ToastManager';
import { Icon, IconButton } from './primitives';

const CLAMP_LINES = 22;

function resolveTarget(path: string | null): string | null {
    const st = useStore.getState();
    const target = path || st.tabs.find((t) => t.id === st.activeTabId)?.path || null;
    if (!target) return null;
    const isAbsolute = /^([a-zA-Z]:[\\/]|\/|\\\\)/.test(target);
    if (isAbsolute || !st.activeRoot) return target;
    const root = st.activeRoot.replace(/[\\/]+$/, '');
    const sep = root.includes('\\') ? '\\' : '/';
    return `${root}${sep}${target.replace(/^\.[\\/]/, '').replace(/[\\/]/g, sep)}`;
}

const CodeBlock: React.FC<{ info: string; body: string; actionable: boolean }> = ({ info, body, actionable }) => {
    const { lang, path } = useMemo(() => parseFenceInfo(info), [info]);
    const [copied, setCopied] = useState(false);
    const [applyState, setApplyState] = useState<'idle' | 'busy' | 'ok'>('idle');
    const lineCount = useMemo(() => body.split('\n').length, [body]);
    const [expanded, setExpanded] = useState(false);
    const canApply = actionable && !looksLikeToolPayload(body);

    const copy = useCallback(() => {
        navigator.clipboard.writeText(body).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1400);
        }).catch(() => { });
    }, [body]);

    const insert = useCallback(() => {
        window.dispatchEvent(new CustomEvent('editor:insert-at-cursor', { detail: { text: body } }));
    }, [body]);

    const apply = useCallback(async () => {
        const target = resolveTarget(path);
        if (!target) {
            showToast('Open a file or name one on the code fence (```ts:path/to/file.ts) to apply this block.', 'warning');
            return;
        }
        setApplyState('busy');
        try {
            await applyCodeToFile(target, body);
            window.dispatchEvent(new CustomEvent('editor:reload-file', { detail: { path: target } }));
            setApplyState('ok');
            setTimeout(() => setApplyState('idle'), 2000);
        } catch (e: any) {
            setApplyState('idle');
            showToast(`Apply failed: ${e?.message || e}`, 'error');
        }
    }, [path, body]);

    const clamped = lineCount > CLAMP_LINES && !expanded;
    return (
        <div className={`cx-code${clamped ? ' is-clamped' : ''}`}>
            <div className="cx-code-bar">
                {path
                    ? <span className="cx-code-path cx-ellipsis" title={path}>{basename(path)}</span>
                    : <span className="cx-ellipsis">{lang || 'text'}</span>}
                {path && lang && <span className="cx-muted">{lang}</span>}
                <span className="cx-grow" />
                <IconButton icon={copied ? 'check' : 'copy'} label={copied ? 'Copied' : 'Copy'} onClick={copy} />
                {actionable && <IconButton icon="insert" label="Insert at cursor" onClick={insert} />}
                {canApply && (
                    <button type="button" className="cx-btn" onClick={apply} disabled={applyState === 'busy'} title={`Write this block to ${path || 'the active file'}`}>
                        <Icon name={applyState === 'ok' ? 'check' : applyState === 'busy' ? 'loading' : 'save'} spin={applyState === 'busy'} />
                        {applyState === 'ok' ? 'Applied' : 'Apply'}
                    </button>
                )}
            </div>
            <pre><code>{body}</code></pre>
            {lineCount > CLAMP_LINES && (
                <button type="button" className="cx-code-more" onClick={() => setExpanded((v) => !v)}>
                    {expanded ? 'Collapse' : `Show all ${lineCount} lines`}
                </button>
            )}
        </div>
    );
};

function textOf(node: any): string {
    if (!node) return '';
    if (node.type === 'text') return node.value || '';
    return (node.children || []).map(textOf).join('');
}

const Markdown: React.FC<{ content: string; streaming?: boolean }> = ({ content, streaming }) => {
    const components = useMemo<Components>(() => ({
        pre: ({ node }) => {
            const code: any = (node as any)?.children?.find((c: any) => c.tagName === 'code');
            const cls: string[] = code?.properties?.className || [];
            const lang = (cls.find((c) => String(c).startsWith('language-')) || '').toString().slice('language-'.length);
            const meta: string = code?.data?.meta || '';
            const body = textOf(code).replace(/\n$/, '');
            return <CodeBlock info={`${lang}${meta ? ' ' + meta : ''}`} body={body} actionable={!streaming} />;
        },
        a: ({ href, children }) => (
            <a
                href={href}
                onClick={(e) => {
                    e.preventDefault();
                    if (href) window.open(href, '_blank', 'noopener,noreferrer');
                }}
            >
                {children}
            </a>
        ),
    }), [streaming]);

    return (
        <div className="cx-md">
            <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{content}</ReactMarkdown>
        </div>
    );
};

export default memo(Markdown);
