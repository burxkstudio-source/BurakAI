import {useState} from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {Check, Copy, ExternalLink} from 'lucide-react';

interface MarkdownMessageProps {
  content: string;
  streaming?: boolean;
  onOpenHtmlPreview?: (html: string) => void;
}

function CodeBlock({
  className,
  children,
  onOpenHtmlPreview,
}: {
  className?: string;
  children: React.ReactNode;
  onOpenHtmlPreview?: (html: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const language = /language-(\w+)/.exec(className || '')?.[1] || '';
  const codeText = String(children).replace(/\n$/, '');
  const isHtml =
    language.toLowerCase() === 'html' &&
    (codeText.includes('<html') || codeText.includes('<div') || codeText.includes('<section'));

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(codeText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard restrictions
    }
  };

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-slate-900/10 bg-[#0F172A] shadow-sm">
      <div className="flex items-center justify-between border-b border-white/10 bg-white/[0.04] px-3.5 py-2">
        <span className="font-mono text-[11px] uppercase tracking-wider text-slate-300">
          {language || 'kod'}
        </span>
        <div className="flex items-center gap-2">
          {isHtml && onOpenHtmlPreview && (
            <button
              type="button"
              onClick={() => onOpenHtmlPreview(codeText)}
              className="flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium text-sky-300 transition hover:bg-sky-500/20 whitespace-nowrap shrink-0"
            >
              <ExternalLink className="h-3 w-3" />
              Önizle
            </button>
          )}
          <button
            type="button"
            onClick={handleCopy}
            className="flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium text-slate-200 transition hover:bg-white/10 hover:text-white whitespace-nowrap shrink-0"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
            {copied ? 'Kopyalandı' : 'Kopyala'}
          </button>
        </div>
      </div>
      <pre className="custom-scroll overflow-x-auto p-3.5 text-[13px] leading-relaxed text-slate-100">
        <code className="font-mono">{codeText}</code>
      </pre>
    </div>
  );
}

export function MarkdownMessage({content, streaming, onOpenHtmlPreview}: MarkdownMessageProps) {
  return (
    <div className={`burak-prose ${streaming ? 'stream-cursor' : ''}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({href, children}) => {
            const raw = (href || '').trim();
            const isRelative = raw.startsWith('#') || (raw.startsWith('/') && !raw.startsWith('//'));
            let safeHref: string | null = isRelative ? raw : null;
            if (!safeHref && raw) {
              try {
                const parsed = new URL(raw);
                if (
                  parsed.protocol === 'http:' ||
                  parsed.protocol === 'https:' ||
                  parsed.protocol === 'mailto:'
                ) {
                  safeHref = parsed.toString();
                }
              } catch {
                safeHref = null;
              }
            }
            if (!safeHref) return <span className="underline decoration-slate-300">{children}</span>;
            return (
              <a href={safeHref} target="_blank" rel="noopener noreferrer">
                {children}
              </a>
            );
          },
          code: ({className, children, ...props}) => {
            const isBlock = Boolean(className) || String(children).includes('\n');
            if (isBlock) {
              return (
                <CodeBlock className={className} onOpenHtmlPreview={onOpenHtmlPreview}>
                  {children}
                </CodeBlock>
              );
            }
            return (
              <code className={className} {...props}>
                {children}
              </code>
            );
          },
          pre: ({children}) => <>{children}</>,
        }}
      >
        {content || ''}
      </ReactMarkdown>
    </div>
  );
}
