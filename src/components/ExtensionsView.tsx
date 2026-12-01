import React, { useState, useEffect } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useStore } from '../store';
import ExtensionDetails from './ExtensionDetails';
import { installExtensionSafely, InstallCancelled } from '../application/extensions/installExtension';
import { EXTENSIONS_SEARCH_EVENT, takePendingExtensionsSearch } from '../application/extensions/openExtensionsSearch';
import { fetchExtensionBlocklist, type BlockedExtension } from '../infrastructure/extensions/marketplaceSafety';

interface ExtensionItemProps {
    ext: any;
    isInstalled?: boolean;
    onInstall?: () => void;
    onClick?: () => void;
    /** Set when this (installed) extension is on the removed-packages blocklist. */
    blockedInstalled?: BlockedExtension;
}

const iconFont: React.CSSProperties = { fontFamily: 'codicon', fontStyle: 'normal' };

const ExtensionItem: React.FC<ExtensionItemProps> = ({ ext, isInstalled, onInstall, onClick, blockedInstalled }) => {
    const [installing, setInstalling] = useState(false);
    const [installed, setInstalled] = useState(isInstalled);
    const [error, setError] = useState<string | null>(null);

    const displayName = ext.displayName || ext.name;
    const publisher = ext.publisher || ext.namespace || ext.publisherName;
    const name = ext.name;
    const version = ext.version;
    const description = ext.description || "No description provided.";

    // Robust icon resolution with official Marketplace fallback
    const icon = ext.iconUrl ||
        ext.icon_url ||
        ext.base64_icon ||
        (publisher && name ? `https://${publisher}.gallery.vsassets.io/_apis/public/gallery/publisher/${publisher}/extension/${name}/latest/assetbyname/Microsoft.VisualStudio.Services.Icons.Default` : null) ||
        (publisher && name ? `https://open-vsx.org/api/${publisher}/${name}/icon` : null) ||
        "https://open-vsx.org/api/icons/default.png";

    // Format stats
    const downloads = ext.downloadCount ? (ext.downloadCount > 1000 ? (ext.downloadCount / 1000).toFixed(1) + "k" : ext.downloadCount) : null;
    const rating = ext.averageRating ? ext.averageRating.toFixed(1) : null;

    const blockedKind: string | undefined = ext.blocked || blockedInstalled?.kind;

    // Safety check → prompt when needed → verified download (application/extensions/installExtension).
    const handleInstall = async (e: React.MouseEvent) => {
        e.stopPropagation();
        if (installed || installing || ext.blocked) return;
        setInstalling(true);
        setError(null);
        try {
            await installExtensionSafely(publisher, ext.name, version);
            setInstalled(true);
            if (onInstall) onInstall();
        } catch (err: any) {
            if (!(err instanceof InstallCancelled)) {
                console.error("Installation failed:", err);
                // Refusals explain themselves (blocked, failed checksum/signature, offline…).
                setError(String(err?.message ?? err).slice(0, 200) || 'Failed');
                setTimeout(() => setError(null), 10000);
            }
        } finally {
            setInstalling(false);
        }
    };

    return (
        <div className={`extension-item interactive-hover ${installed ? 'installed' : ''}`}
            onClick={onClick}
            style={{
                display: 'flex',
                padding: '10px 12px',
                borderBottom: '1px solid var(--glass-border)',
                gap: '12px',
                fontSize: '13px',
                cursor: 'pointer',
                position: 'relative',
                transition: 'background 0.2s ease'
            }}>
            <div className="extension-icon glass-card" style={{
                flexShrink: 0,
                width: '42px',
                height: '42px',
                padding: '4px',
                background: 'rgba(255, 255, 255, 0.03)'
            }}>
                <img
                    src={icon}
                    alt={displayName}
                    style={{ width: '100%', height: '100%', borderRadius: '4px', objectFit: 'contain' }}
                    onError={(e) => { (e.target as HTMLImageElement).src = "https://open-vsx.org/api/icons/default.png"; }}
                />
            </div>
            <div className="extension-details" style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '8px' }}>
                    <span style={{ fontWeight: 600, color: 'var(--vscode-foreground)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{displayName}</span>
                    <span style={{ fontSize: '11px', opacity: 0.6 }}>v{version}</span>
                </div>
                <div style={{ color: 'var(--vscode-textLink-foreground)', fontSize: '12px', marginBottom: '2px', display: 'flex', alignItems: 'center', gap: 4 }}>
                    {ext.verified && (
                        <i className="codicon codicon-verified-filled" title="Verified publisher" style={{ ...iconFont, fontSize: 12, color: 'var(--vscode-extensionIcon-verifiedForeground, var(--vscode-textLink-foreground))' }} />
                    )}
                    {publisher}
                </div>
                {blockedKind && (
                    <div style={{ color: 'var(--vscode-errorForeground)', fontSize: '11px', display: 'flex', alignItems: 'center', gap: 4, marginBottom: 2 }}>
                        <i className="codicon codicon-error" style={{ ...iconFont, fontSize: 12 }} />
                        {installed ? `Reported as ${blockedKind} — uninstall it` : `Blocked: reported as ${blockedKind}`}
                    </div>
                )}
                {error && (
                    <div style={{ color: 'var(--vscode-errorForeground)', fontSize: '11px', marginBottom: 2 }}>{error}</div>
                )}
                <div style={{ opacity: 0.5, fontSize: '12px', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', lineHeight: '1.3' }}>{description}</div>

                <div style={{ display: 'flex', gap: '12px', marginTop: '6px', fontSize: '11px', opacity: 0.5, alignItems: 'center' }}>
                    {downloads && <span><i className="codicon codicon-cloud-download" style={{ fontFamily: 'codicon', fontStyle: 'normal', fontSize: '11px', marginRight: '4px' }}></i>{downloads}</span>}
                    {rating && <span><i className="codicon codicon-star-full" style={{ fontFamily: 'codicon', fontStyle: 'normal', fontSize: '11px', marginRight: '4px', color: '#f1c40f' }}></i>{rating}</span>}
                    {ext.categories && ext.categories.length > 0 && (
                        <span style={{ padding: '1px 6px', background: 'rgba(255,255,255,0.05)', borderRadius: '4px' }}>
                            {ext.categories[0]}
                        </span>
                    )}
                </div>

                {installed && (
                    <div className="extension-actions" style={{ display: 'flex', gap: '12px', marginTop: '8px', fontSize: '14px', opacity: 0.7 }}>
                        <i className="codicon codicon-settings-gear interactive-hover" style={{ fontFamily: 'codicon', fontStyle: 'normal', cursor: 'pointer' }} title="Extension Settings"></i>
                        <i className="codicon codicon-debug-pause interactive-hover" style={{ fontFamily: 'codicon', fontStyle: 'normal', cursor: 'pointer' }} title="Disable"></i>
                        <i className="codicon codicon-trash interactive-hover" style={{ fontFamily: 'codicon', fontStyle: 'normal', cursor: 'pointer', color: 'var(--vscode-errorForeground)' }} title="Uninstall"></i>
                    </div>
                )}
            </div>

            {!installed && !ext.blocked && (
                <button
                    className="glass-button primary"
                    onClick={handleInstall}
                    disabled={installing}
                    style={{
                        padding: '4px 10px',
                        fontSize: '11px',
                        fontWeight: 600,
                        alignSelf: 'center',
                        flexShrink: 0,
                        marginLeft: 'auto'
                    }}
                >
                    {installing ? 'Installing...' : 'Install'}
                </button>
            )}
        </div>
    );
};


const ExtensionsView: React.FC = () => {
    const {
        installedExtensions,
        marketExtensions,
        popularExtensions,
        isSearchingExtensions,
        searchExtensions,
        refreshInstalledExtensions,
        refreshPopularExtensions,
        selectedExtensionId,
        setSelectedExtensionId
    } = useStore(useShallow(s => ({
        installedExtensions: s.installedExtensions,
        marketExtensions: s.marketExtensions,
        popularExtensions: s.popularExtensions,
        isSearchingExtensions: s.isSearchingExtensions,
        searchExtensions: s.searchExtensions,
        refreshInstalledExtensions: s.refreshInstalledExtensions,
        refreshPopularExtensions: s.refreshPopularExtensions,
        selectedExtensionId: s.selectedExtensionId,
        setSelectedExtensionId: s.setSelectedExtensionId,
    })));

    const [searchQuery, setSearchQuery] = useState('');
    const [activeAccordion, setActiveAccordion] = useState<string | null>('marketplace');
    const [blocklist, setBlocklist] = useState<BlockedExtension[]>([]);

    useEffect(() => {
        refreshInstalledExtensions();
        refreshPopularExtensions();
        void fetchExtensionBlocklist().then(setBlocklist);
    }, []);

    // VS Code filters: "@installed …" filters the Installed list locally; everything
    // else (incl. "@category:themes", "@popular") is a gallery search.
    const runSearch = (query: string) => {
        const trimmed = query.trim();
        if (/^@installed\b/i.test(trimmed)) {
            setActiveAccordion('installed');
            return;
        }
        searchExtensions(trimmed);
        if (trimmed) setActiveAccordion('marketplace');
    };

    // Searches requested from elsewhere ("Browse Additional Color Themes…").
    useEffect(() => {
        const apply = (query: string) => {
            setSelectedExtensionId(null);
            setSearchQuery(query);
            runSearch(query);
        };
        const waiting = takePendingExtensionsSearch();
        if (waiting) apply(waiting);
        const onSearch = () => {
            const query = takePendingExtensionsSearch();
            if (query) apply(query);
        };
        window.addEventListener(EXTENSIONS_SEARCH_EVENT, onSearch);
        return () => window.removeEventListener(EXTENSIONS_SEARCH_EVENT, onSearch);
    }, []);

    const handleSearch = (e: React.FormEvent) => {
        e.preventDefault();
        runSearch(searchQuery);
    };

    const installedFilter = /^@installed\b/i.test(searchQuery.trim())
        ? searchQuery.trim().replace(/^@installed\b/i, '').trim().toLowerCase()
        : '';
    const visibleInstalled = installedFilter
        ? installedExtensions.filter((i: any) => `${i.publisher}.${i.name} ${i.displayName || ''}`.toLowerCase().includes(installedFilter))
        : installedExtensions;
    const blockedById = new Map(blocklist.map((b) => [b.id, b]));

    const toggleAccordion = (id: string) => {
        setActiveAccordion(activeAccordion === id ? null : id);
    };

    const isInstalled = (ext: any) => {
        const id = `${ext.publisher || ext.namespace || ext.publisherName}.${ext.name}`;
        return installedExtensions.some(i => `${i.publisher}.${i.name}` === id);
    };

    if (selectedExtensionId) {
        return <ExtensionDetails extensionId={selectedExtensionId} onBack={() => setSelectedExtensionId(null)} />;
    }

    return (
        <div className="extensions-view glass-panel" style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
            <div className="extensions-header" style={{ padding: '12px', borderBottom: '1px solid var(--glass-border)' }}>
                <form onSubmit={handleSearch} style={{ position: 'relative' }}>
                    <i className="codicon codicon-search" style={{
                        fontFamily: 'codicon',
                        fontStyle: 'normal',
                        position: 'absolute',
                        left: '10px',
                        top: '50%',
                        transform: 'translateY(-50%)',
                        fontSize: '14px',
                        opacity: 0.5,
                        zIndex: 1
                    }}></i>
                    <input
                        type="text"
                        placeholder="Search Extensions in Open VSX (@installed, @category:themes, @popular)"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        className="glass-input"
                        style={{
                            width: '100%',
                            padding: '8px 32px 8px 32px',
                            fontSize: '12px'
                        }}
                    />
                    {isSearchingExtensions && (
                        <div style={{ position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)' }}>
                            <i className="codicon codicon-loading codicon-modifier-spin" style={{ fontFamily: 'codicon', fontStyle: 'normal', fontSize: '14px', opacity: 0.6 }}></i>
                        </div>
                    )}
                </form>
            </div>

            <div className="extensions-content" style={{ flex: 1, overflowY: 'auto' }}>
                {/* Installed Accordion */}
                <div className="accordion-section">
                    <div
                        className="accordion-header interactive-hover"
                        onClick={() => toggleAccordion('installed')}
                        style={{
                            display: 'flex',
                            alignItems: 'center',
                            padding: '8px 12px',
                            fontWeight: 600,
                            cursor: 'pointer',
                            background: 'rgba(255,255,255,0.03)',
                            fontSize: '11px',
                            color: 'var(--vscode-sideBar-foreground)',
                            textTransform: 'uppercase',
                            letterSpacing: '0.5px'
                        }}
                    >
                        <i className={`codicon codicon-chevron-${activeAccordion === 'installed' ? 'down' : 'right'}`} style={{ fontFamily: 'codicon', fontStyle: 'normal', marginRight: '8px', opacity: 0.7 }}></i>
                        <span>Installed</span>
                        <span style={{
                            marginLeft: 'auto',
                            background: 'rgba(255,255,255,0.1)',
                            color: 'var(--vscode-foreground)',
                            padding: '1px 8px',
                            borderRadius: '10px',
                            fontSize: '10px',
                            fontWeight: 700
                        }}>{visibleInstalled.length}</span>
                    </div>
                    {activeAccordion === 'installed' && (
                        <div className="accordion-content">
                            {visibleInstalled.length > 0 ? (
                                visibleInstalled.map(ext => (
                                    <ExtensionItem
                                        key={`${ext.publisher}.${ext.name}`}
                                        ext={ext}
                                        isInstalled={true}
                                        blockedInstalled={blockedById.get(`${ext.publisher}.${ext.name}`.toLowerCase())}
                                        onClick={() => setSelectedExtensionId(`${ext.publisher}.${ext.name}`)}
                                    />
                                ))
                            ) : (
                                <div style={{ padding: '24px', textAlign: 'center', opacity: 0.4, fontSize: '12px' }}>No extensions installed.</div>
                            )}
                        </div>
                    )}
                </div>

                {/* Marketplace Results / Popular Accordion */}
                <div className="accordion-section" style={{ marginTop: '1px' }}>
                    <div
                        className="accordion-header interactive-hover"
                        onClick={() => toggleAccordion('marketplace')}
                        style={{
                            display: 'flex',
                            alignItems: 'center',
                            padding: '8px 12px',
                            fontWeight: 600,
                            cursor: 'pointer',
                            background: 'rgba(255,255,255,0.03)',
                            fontSize: '11px',
                            color: 'var(--vscode-sideBar-foreground)',
                            textTransform: 'uppercase',
                            letterSpacing: '0.5px'
                        }}
                    >
                        <i className={`codicon codicon-chevron-${activeAccordion === 'marketplace' ? 'down' : 'right'}`} style={{ fontFamily: 'codicon', fontStyle: 'normal', marginRight: '8px', opacity: 0.7 }}></i>
                        <span>{searchQuery && marketExtensions.length > 0 ? 'Marketplace' : 'Popular'}</span>
                    </div>
                    {activeAccordion === 'marketplace' && (
                        <div className="accordion-content">
                            {searchQuery ? (
                                marketExtensions.length > 0 ? (
                                    marketExtensions.map(ext => (
                                        <ExtensionItem
                                            key={`${ext.publisher || ext.namespace || ext.publisherName}.${ext.name}`}
                                            ext={ext}
                                            isInstalled={isInstalled(ext)}
                                            onInstall={refreshInstalledExtensions}
                                            onClick={() => setSelectedExtensionId(`${ext.publisher || ext.namespace || ext.publisherName}.${ext.name}`)}
                                        />
                                    ))
                                ) : (
                                    !isSearchingExtensions && <div style={{ padding: '24px', textAlign: 'center', opacity: 0.4, fontSize: '12px' }}>No results found for "{searchQuery}".</div>
                                )
                            ) : (
                                popularExtensions.length > 0 ? (
                                    popularExtensions.map(ext => (
                                        <ExtensionItem
                                            key={`${ext.publisher || ext.namespace || ext.publisherName}.${ext.name}`}
                                            ext={ext}
                                            isInstalled={isInstalled(ext)}
                                            onInstall={refreshInstalledExtensions}
                                            onClick={() => setSelectedExtensionId(`${ext.publisher || ext.namespace || ext.publisherName}.${ext.name}`)}
                                        />
                                    ))
                                ) : (
                                    <div style={{ padding: '24px', textAlign: 'center', opacity: 0.4, fontSize: '12px' }}>Loading popular extensions...</div>
                                )
                            )}
                        </div>
                    )}
                </div>
            </div>
            <style>{`
                .extension-item:hover {
                    background: rgba(255, 255, 255, 0.05) !important;
                }
                .codicon-modifier-spin {
                    animation: codicon-spin 1s linear infinite;
                }
                @keyframes codicon-spin {
                    from { transform: rotate(0deg); }
                    to { transform: rotate(360deg); }
                }
            `}</style>
        </div>
    );
};

export default ExtensionsView;
