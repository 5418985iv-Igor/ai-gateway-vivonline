import { useState } from 'react';
import { Download, FileCode2, FileText } from 'lucide-react';
import { GeneratedFile } from '../types/gateway';
import { CodeBlock } from './CodeBlock';

interface FilesSectionProps {
  files: GeneratedFile[];
  onDownloadArchive: () => void;
  isExporting: boolean;
}

export function FilesSection({
  files,
  onDownloadArchive,
  isExporting,
}: FilesSectionProps) {
  const [selectedPath, setSelectedPath] = useState<string>(
    files[0]?.path || 'docker-compose.yml',
  );

  const activeFile = files.find((f) => f.path === selectedPath) || files[0];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A] md:text-[28px]">
            Конфигурационные файлы и экспорт
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-slate-600">
            Готовый комплект файлов для загрузки в <span className="font-mono text-xs">/opt/ai-gateway</span> на сервере. Скриптам в архиве автоматически назначены права исполнения (<span className="font-mono text-xs">chmod 755</span>).
          </p>
        </div>
        <button
          type="button"
          onClick={onDownloadArchive}
          disabled={isExporting}
          className="inline-flex items-center gap-2 rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#1E40AF] disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Download className="h-4 w-4" />
          {isExporting ? 'Сборка архива...' : 'Скачать весь архив (.zip)'}
        </button>
      </div>

      <div className="grid gap-6 lg:grid-cols-[290px_1fr] items-start">
        <div className="overflow-hidden rounded-lg border border-[#E2E6EC] bg-white">
          <div className="border-b border-[#E2E6EC] px-4 py-3 text-xs font-semibold text-slate-500">
            Состав архива deploy/ ({files.length} файлов)
          </div>
          <div className="divide-y divide-[#E2E6EC]">
            {files.map((file) => {
              const isActive = activeFile?.path === file.path;
              const Icon = file.language === 'markdown' || file.language === 'text'
                ? FileText
                : FileCode2;

              return (
                <button
                  key={file.path}
                  type="button"
                  onClick={() => setSelectedPath(file.path)}
                  className={`flex w-full items-start gap-2.5 px-4 py-3 text-left transition-colors cursor-pointer ${
                    isActive
                      ? 'bg-[#EFF6FF] text-[#1D4ED8]'
                      : 'text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <Icon
                    className={`mt-0.5 h-4 w-4 shrink-0 ${
                      isActive ? 'text-[#1D4ED8]' : 'text-slate-400'
                    }`}
                  />
                  <div className="min-w-0">
                    <div className="truncate font-mono text-xs font-medium">
                      {file.path}
                    </div>
                    <div className="mt-0.5 line-clamp-2 text-[11px] text-slate-500">
                      {file.summary}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {activeFile && (
          <div className="min-w-0 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
              <span>{activeFile.summary}</span>
              <span className="font-mono tabular-nums">
                Строк: {activeFile.content.split('\n').length}
              </span>
            </div>
            <CodeBlock
              title={activeFile.path}
              filename={activeFile.path}
              code={activeFile.content}
              showLineNumbers
              maxHeightClass="max-h-[620px]"
            />
          </div>
        )}
      </div>
    </div>
  );
}
