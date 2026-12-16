import { useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';
import { copyToClipboard, downloadTextFile } from '../utils/archive';

interface CodeBlockProps {
  title?: string;
  code: string;
  filename?: string;
  showLineNumbers?: boolean;
  maxHeightClass?: string;
}

export function CodeBlock({
  title,
  code,
  filename,
  showLineNumbers = false,
  maxHeightClass = 'max-h-[540px]',
}: CodeBlockProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    const ok = await copyToClipboard(code);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  const lines = code.split('\n');

  return (
    <div className="overflow-hidden rounded-lg border border-slate-800 bg-[#0F172A] text-slate-100">
      <div className="flex items-center justify-between gap-4 border-b border-slate-800 bg-slate-900/90 px-4 py-2.5">
        <span className="truncate font-mono text-xs text-slate-300">
          {title || filename || 'Конфигурация'}
        </span>
        <div className="flex items-center gap-2 shrink-0">
          {filename && (
            <button
              type="button"
              onClick={() => downloadTextFile(filename, code)}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              Скачать
            </button>
          )}
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-200 transition-colors hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-400" />
                Скопировано
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                Копировать
              </>
            )}
          </button>
        </div>
      </div>
      <pre className={`${maxHeightClass} overflow-auto p-4 font-mono text-[12.5px] leading-6 text-slate-100`}>
        {showLineNumbers ? (
          <code className="block">
            {lines.map((line, index) => (
              <div key={index} className="flex">
                <span className="mr-4 inline-block w-8 shrink-0 select-none text-right tabular-nums text-slate-500">
                  {index + 1}
                </span>
                <span className="whitespace-pre">{line || ' '}</span>
              </div>
            ))}
          </code>
        ) : (
          <code className="whitespace-pre">{code}</code>
        )}
      </pre>
    </div>
  );
}
