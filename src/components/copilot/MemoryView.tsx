// Memory surface: browse what the agent has stored in the workspace .aim brain.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { listMemorySlots, type MemorySlot } from '../../infrastructure/chat/chatPanelGateway';
import { formatRelativeTime } from '../../domain/chat/chatFormat';
import { Icon, IconButton } from './primitives';

const MemoryView: React.FC = () => {
    const [slots, setSlots] = useState<MemorySlot[]>([]);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [query, setQuery] = useState('');
    const [category, setCategory] = useState<string | null>(null);
    const [openId, setOpenId] = useState<string | null>(null);

    const refresh = useCallback(async () => {
        setLoading(true);
        setError(null);
        try { setSlots(await listMemorySlots()); }
        catch (e: any) { setError(String(e?.message || e)); }
        finally { setLoading(false); }
    }, []);

    useEffect(() => { void refresh(); }, [refresh]);

    const categories = useMemo(() => {
        const counts = new Map<string, number>();
        for (const s of slots) counts.set(s.category || 'other', (counts.get(s.category || 'other') || 0) + 1);
        return [...counts.entries()].sort((a, b) => b[1] - a[1]);
    }, [slots]);

    const visible = useMemo(() => {
        const q = query.trim().toLowerCase();
        return slots
            .filter((s) => !category || (s.category || 'other') === category)
            .filter((s) => !q || s.content.toLowerCase().includes(q) || (s.tags || []).some((t) => t.toLowerCase().includes(q)))
            .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    }, [slots, query, category]);

    return (
        <div className="cx-body">
            <div className="cx-memory-bar">
                <input type="text" value={query} placeholder="Search memory" onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.stopPropagation()} aria-label="Search memory" />
                <IconButton icon={loading ? 'loading' : 'refresh'} spin={loading} label="Reload memory" onClick={() => void refresh()} disabled={loading} />
            </div>
            {categories.length > 1 && (
                <div className="cx-memory-cats" role="radiogroup" aria-label="Category">
                    <button type="button" className={`cx-tag${!category ? ' is-active' : ''}`} onClick={() => setCategory(null)} aria-checked={!category} role="radio">All {slots.length}</button>
                    {categories.map(([c, n]) => (
                        <button key={c} type="button" role="radio" aria-checked={category === c} className={`cx-tag${category === c ? ' is-active' : ''}`} onClick={() => setCategory(category === c ? null : c)}>
                            {c} {n}
                        </button>
                    ))}
                </div>
            )}
            <div className="cx-scroll">
                {error && <div className="cx-center-note"><Icon name="warning" />Couldn’t read memory: {error}</div>}
                {!error && !loading && !slots.length && (
                    <div className="cx-center-note">
                        <Icon name="database" />
                        <span>Nothing stored yet. The agent saves lessons, decisions and code notes here as it works.</span>
                    </div>
                )}
                {!error && slots.length > 0 && !visible.length && <div className="cx-center-note">No memories match.</div>}
                <ul className="cx-memory-list">
                    {visible.map((s) => {
                        const open = openId === s.id;
                        return (
                            <li key={s.id} className={`cx-slot${open ? ' is-open' : ''}`}>
                                <div className="cx-slot-top">
                                    <span className="cx-tag">{s.category || 'other'}</span>
                                    <span className="cx-grow" />
                                    {s.timestamp ? <span>{formatRelativeTime(s.timestamp)}</span> : null}
                                    <IconButton icon={open ? 'fold' : 'unfold'} label={open ? 'Collapse' : 'Expand'} onClick={() => setOpenId(open ? null : s.id)} />
                                </div>
                                <div className="cx-slot-content">{s.content}</div>
                                {(s.tags || []).length > 0 && (
                                    <div className="cx-slot-tags">{s.tags!.map((t) => <span key={t} className="cx-tag">#{t}</span>)}</div>
                                )}
                            </li>
                        );
                    })}
                </ul>
            </div>
        </div>
    );
};

export default MemoryView;
