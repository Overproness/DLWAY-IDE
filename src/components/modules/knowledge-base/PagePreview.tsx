import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { wikilinksToKbLinks, kbLinkTarget } from '../../../application/modules/knowledgeBase/service';

const PagePreview: React.FC<{ markdown: string; onNavigate: (title: string) => void }> = ({ markdown, onNavigate }) => {
    const transformed = wikilinksToKbLinks(markdown);
    return (
        <div style={{ padding: '12px 20px', overflowY: 'auto', height: '100%', fontSize: 13, lineHeight: 1.6 }}>
            <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={{
                    a: ({ href, children, ...props }) => {
                        const target = href ? kbLinkTarget(href) : null;
                        if (target) {
                            return (
                                <a
                                    href="#"
                                    onClick={(e) => {
                                        e.preventDefault();
                                        onNavigate(target);
                                    }}
                                    style={{ color: 'var(--color-accent-blue)', textDecoration: 'none', borderBottom: '1px dashed var(--color-accent-blue)' }}
                                >
                                    {children}
                                </a>
                            );
                        }
                        return (
                            <a href={href} target="_blank" rel="noopener noreferrer" {...props}>
                                {children}
                            </a>
                        );
                    },
                }}
            >
                {transformed}
            </ReactMarkdown>
        </div>
    );
};

export default PagePreview;
