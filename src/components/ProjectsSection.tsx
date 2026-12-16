import { useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { GatewayState, ProjectAlias } from '../types/gateway';
import { generateProjectSnippets } from '../utils/generators';
import { CodeBlock } from './CodeBlock';

interface ProjectsSectionProps {
  state: GatewayState;
  onAddProject: (project: ProjectAlias) => void;
  onUpdateProject: (id: string, patch: Partial<ProjectAlias>) => void;
  onDeleteProject: (id: string) => void;
}

type SnippetTab = 'key' | 'curl' | 'python' | 'node';

export function ProjectsSection({
  state,
  onAddProject,
  onUpdateProject,
  onDeleteProject,
}: ProjectsSectionProps) {
  const { providers, projects } = state;
  const [selectedId, setSelectedId] = useState<string>(projects[0]?.id || '');
  const [snippetTab, setSnippetTab] = useState<SnippetTab>('key');
  const [showAddForm, setShowAddForm] = useState(false);

  const availableModels = useMemo(
    () =>
      providers
        .filter((provider) => !provider.hidden)
        .flatMap((provider) =>
          provider.models.map((model) => ({
            providerId: provider.id,
            providerName: provider.name,
            providerEnabled: provider.enabled,
            modelId: model.modelId,
            alias: model.alias,
            label: model.label,
          })),
        ),
    [providers],
  );

  const [draft, setDraft] = useState({
    projectName: '',
    modelAlias: '',
    keyAlias: '',
    description: '',
    primaryModel: availableModels[0]?.modelId || 'deepseek/deepseek-chat',
    maxBudgetUsd: 50,
    budgetDuration: '30d' as '1d' | '7d' | '30d',
    rpmLimit: 60,
    tpmLimit: 100000,
  });

  const selectedProject =
    projects.find((p) => p.id === selectedId) || projects[0] || null;

  const snippets = selectedProject
    ? generateProjectSnippets(state, selectedProject)
    : null;

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft.projectName.trim() || !draft.modelAlias.trim()) return;
    const chosen =
      availableModels.find((m) => m.modelId === draft.primaryModel) ||
      availableModels[0];

    const newProject: ProjectAlias = {
      id: `proj-${Date.now().toString(36)}`,
      projectName: draft.projectName.trim(),
      keyAlias:
        draft.keyAlias.trim() ||
        draft.projectName
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/(^-|-$)/g, '') ||
        'corp-app',
      modelAlias: draft.modelAlias
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-_]+/g, '-'),
      description: draft.description.trim() || 'Корпоративное приложение',
      primaryProviderId: chosen?.providerId || 'deepseek',
      primaryModel: chosen?.modelId || 'deepseek/deepseek-chat',
      fallbackAlias: '',
      maxBudgetUsd: Math.max(1, Number(draft.maxBudgetUsd) || 50),
      budgetDuration: draft.budgetDuration,
      rpmLimit: Math.max(1, Number(draft.rpmLimit) || 60),
      tpmLimit: Math.max(1000, Number(draft.tpmLimit) || 100000),
      timeoutSec: 90,
      active: true,
    };

    onAddProject(newProject);
    setSelectedId(newProject.id);
    setDraft({
      projectName: '',
      modelAlias: '',
      keyAlias: '',
      description: '',
      primaryModel: availableModels[0]?.modelId || 'deepseek/deepseek-chat',
      maxBudgetUsd: 50,
      budgetDuration: '30d',
      rpmLimit: 60,
      tpmLimit: 100000,
    });
    setShowAddForm(false);
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A] md:text-[28px]">
            Проекты и виртуальные модели
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-slate-600">
            Приложения обращаются только к своим алиасам (<span className="font-mono text-xs">secretary-model</span>, <span className="font-mono text-xs">documents-model</span>) с отдельным виртуальным API-ключом. Реальная модель и лимиты меняются здесь без изменения кода клиентов.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowAddForm((prev) => !prev)}
          className="inline-flex items-center gap-2 rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#1E40AF] whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="h-4 w-4" />
          Новый проект
        </button>
      </div>

      {showAddForm && (
        <form
          onSubmit={handleCreate}
          className="rounded-lg border border-[#E2E6EC] bg-white p-6 space-y-5"
        >
          <h2 className="text-base font-semibold text-[#0F172A]">
            Подключение нового корпоративного проекта
          </h2>
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-slate-700">Название проекта</span>
              <input
                type="text"
                required
                placeholder="Например, HR Assistant"
                value={draft.projectName}
                onChange={(e) => setDraft((d) => ({ ...d, projectName: e.target.value }))}
                className="w-full rounded-lg border border-[#E2E6EC] px-3 py-2 text-sm focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/15"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-slate-700">Алиас модели в API</span>
              <input
                type="text"
                required
                placeholder="hr-model"
                value={draft.modelAlias}
                onChange={(e) => setDraft((d) => ({ ...d, modelAlias: e.target.value }))}
                className="w-full rounded-lg border border-[#E2E6EC] px-3 py-2 font-mono text-sm focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/15"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-slate-700">Alias виртуального ключа</span>
              <input
                type="text"
                placeholder="hr-assistant"
                value={draft.keyAlias}
                onChange={(e) => setDraft((d) => ({ ...d, keyAlias: e.target.value }))}
                className="w-full rounded-lg border border-[#E2E6EC] px-3 py-2 font-mono text-sm focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/15"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-slate-700">Основная реальная модель</span>
              <select
                value={draft.primaryModel}
                onChange={(e) => setDraft((d) => ({ ...d, primaryModel: e.target.value }))}
                className="w-full rounded-lg border border-[#E2E6EC] bg-white px-3 py-2 text-sm focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/15"
              >
                {availableModels.map((m) => (
                  <option key={m.modelId} value={m.modelId}>
                    {m.providerName} — {m.label} {!m.providerEnabled ? '(откл.)' : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-slate-700">Бюджет (USD) и период</span>
              <div className="flex gap-2">
                <input
                  type="number"
                  min={1}
                  value={draft.maxBudgetUsd}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, maxBudgetUsd: Number(e.target.value) }))
                  }
                  className="w-full rounded-lg border border-[#E2E6EC] px-3 py-2 font-mono text-sm tabular-nums"
                />
                <select
                  value={draft.budgetDuration}
                  onChange={(e) =>
                    setDraft((d) => ({
                      ...d,
                      budgetDuration: e.target.value as '1d' | '7d' | '30d',
                    }))
                  }
                  className="rounded-lg border border-[#E2E6EC] bg-white px-2.5 py-2 text-sm"
                >
                  <option value="1d">1д</option>
                  <option value="7d">7д</option>
                  <option value="30d">30д</option>
                </select>
              </div>
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-slate-700">RPM / TPM лимит</span>
              <div className="flex gap-2">
                <input
                  type="number"
                  min={1}
                  value={draft.rpmLimit}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, rpmLimit: Number(e.target.value) }))
                  }
                  className="w-1/2 rounded-lg border border-[#E2E6EC] px-3 py-2 font-mono text-sm tabular-nums"
                  aria-label="RPM лимит"
                />
                <input
                  type="number"
                  min={1000}
                  step={1000}
                  value={draft.tpmLimit}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, tpmLimit: Number(e.target.value) }))
                  }
                  className="w-1/2 rounded-lg border border-[#E2E6EC] px-3 py-2 font-mono text-sm tabular-nums"
                  aria-label="TPM лимит"
                />
              </div>
            </label>
          </div>
          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-slate-700">Описание назначения</span>
            <input
              type="text"
              placeholder="Для каких задач используется модель"
              value={draft.description}
              onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
              className="w-full rounded-lg border border-[#E2E6EC] px-3 py-2 text-sm focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/15"
            />
          </label>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="rounded-lg border border-[#E2E6EC] bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              Отмена
            </button>
            <button
              type="submit"
              className="rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1E40AF] cursor-pointer"
            >
              Добавить проект
            </button>
          </div>
        </form>
      )}

      {/* Таблица проектов */}
      <section className="overflow-hidden rounded-lg border border-[#E2E6EC] bg-white">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-[#E2E6EC] bg-slate-50/70 text-xs font-semibold text-slate-500">
                <th className="px-6 py-3">Проект</th>
                <th className="px-4 py-3">Алиас модели</th>
                <th className="px-4 py-3">Реальная модель</th>
                <th className="px-4 py-3">Fallback</th>
                <th className="px-4 py-3 text-right">Бюджет</th>
                <th className="px-4 py-3 text-right">RPM / TPM</th>
                <th className="px-6 py-3 text-right">Действие</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E6EC]">
              {projects.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-6 py-10 text-center text-sm text-slate-500">
                    Проекты ещё не добавлены. Нажмите «Новый проект», чтобы создать алиас модели и лимиты.
                  </td>
                </tr>
              ) : (
                projects.map((project) => {
                  const isSelected = selectedProject?.id === project.id;
                  const provider = providers.find(
                    (p) => p.id === project.primaryProviderId,
                  );
                  const providerOff = !provider || !provider.enabled;

                  return (
                    <tr
                      key={project.id}
                      onClick={() => setSelectedId(project.id)}
                      className={`cursor-pointer transition-colors ${
                        isSelected ? 'bg-[#EFF6FF]/60' : 'hover:bg-slate-50/70'
                      }`}
                    >
                      <td className="px-6 py-3.5 whitespace-nowrap">
                        <div className="font-semibold text-[#0F172A]">
                          {project.projectName}
                        </div>
                        <div className="font-mono text-xs text-slate-500">
                          {project.keyAlias}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 font-mono text-xs font-medium text-[#1D4ED8] whitespace-nowrap">
                        {project.modelAlias}
                      </td>
                      <td
                        className="px-4 py-3.5 whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <select
                          aria-label={`Модель для ${project.projectName}`}
                          value={project.primaryModel}
                          onChange={(e) => {
                            const found = availableModels.find(
                              (m) => m.modelId === e.target.value,
                            );
                            onUpdateProject(project.id, {
                              primaryModel: e.target.value,
                              primaryProviderId:
                                found?.providerId || project.primaryProviderId,
                            });
                          }}
                          className={`rounded-md border bg-white px-2 py-1 font-mono text-xs focus:border-[#1D4ED8] focus:outline-none ${
                            providerOff
                              ? 'border-amber-300 text-amber-800'
                              : 'border-[#E2E6EC] text-slate-800'
                          }`}
                        >
                          {availableModels.map((m) => (
                            <option key={m.modelId} value={m.modelId}>
                              {m.modelId} {!m.providerEnabled ? '(откл.)' : ''}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td
                        className="px-4 py-3.5 whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <select
                          aria-label={`Резервная модель для ${project.projectName}`}
                          value={project.fallbackAlias}
                          onChange={(e) =>
                            onUpdateProject(project.id, {
                              fallbackAlias: e.target.value,
                            })
                          }
                          className="rounded-md border border-[#E2E6EC] bg-white px-2 py-1 font-mono text-xs text-slate-700 focus:border-[#1D4ED8] focus:outline-none"
                        >
                          <option value="">Без резерва</option>
                          {availableModels.map((m) => (
                            <option key={m.alias} value={m.alias}>
                              {m.alias}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono text-xs tabular-nums text-slate-800 whitespace-nowrap">
                        ${project.maxBudgetUsd} / {project.budgetDuration}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                        {project.rpmLimit} · {project.tpmLimit.toLocaleString('ru-RU')}
                      </td>
                      <td
                        className="px-6 py-3.5 text-right whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          onClick={() => onDeleteProject(project.id)}
                          className="rounded-md p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-700 cursor-pointer"
                          aria-label={`Удалить проект ${project.projectName}`}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Детали выбранного проекта и сниппеты подключения */}
      {selectedProject && snippets && (
        <section className="rounded-lg border border-[#E2E6EC] bg-white p-6 space-y-6">
          <div className="flex flex-col gap-4 border-b border-[#E2E6EC] pb-5 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <h2 className="text-base font-semibold text-[#0F172A]">
                Настройки и подключение: {selectedProject.projectName}
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                {selectedProject.description}
              </p>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-slate-500">Бюджет ($)</span>
                <input
                  type="number"
                  min={1}
                  value={selectedProject.maxBudgetUsd}
                  onChange={(e) =>
                    onUpdateProject(selectedProject.id, {
                      maxBudgetUsd: Math.max(1, Number(e.target.value) || 1),
                    })
                  }
                  className="w-24 rounded-md border border-[#E2E6EC] px-2.5 py-1.5 font-mono text-xs tabular-nums"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-slate-500">RPM лимит</span>
                <input
                  type="number"
                  min={1}
                  value={selectedProject.rpmLimit}
                  onChange={(e) =>
                    onUpdateProject(selectedProject.id, {
                      rpmLimit: Math.max(1, Number(e.target.value) || 1),
                    })
                  }
                  className="w-24 rounded-md border border-[#E2E6EC] px-2.5 py-1.5 font-mono text-xs tabular-nums"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-slate-500">TPM лимит</span>
                <input
                  type="number"
                  min={1000}
                  step={1000}
                  value={selectedProject.tpmLimit}
                  onChange={(e) =>
                    onUpdateProject(selectedProject.id, {
                      tpmLimit: Math.max(1000, Number(e.target.value) || 1000),
                    })
                  }
                  className="w-28 rounded-md border border-[#E2E6EC] px-2.5 py-1.5 font-mono text-xs tabular-nums"
                />
              </label>
            </div>
          </div>

          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1 w-fit">
              {(
                [
                  { id: 'key', label: 'Выпуск ключа' },
                  { id: 'curl', label: 'cURL' },
                  { id: 'python', label: 'Python SDK' },
                  { id: 'node', label: 'Node.js SDK' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setSnippetTab(tab.id)}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    snippetTab === tab.id
                      ? 'bg-white text-[#0F172A] shadow-sm'
                      : 'text-slate-600 hover:text-[#0F172A]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {snippetTab === 'key' && (
              <CodeBlock
                title="Команда выпуска виртуального ключа (запускать на VDS)"
                code={snippets.keyCmd}
              />
            )}
            {snippetTab === 'curl' && (
              <CodeBlock
                title={`Проверка запроса к ${selectedProject.modelAlias}`}
                code={snippets.curl}
              />
            )}
            {snippetTab === 'python' && (
              <CodeBlock
                title="Python (OpenAI-совместимый клиент)"
                code={snippets.python}
              />
            )}
            {snippetTab === 'node' && (
              <CodeBlock
                title="TypeScript / Node.js (OpenAI-совместимый клиент)"
                code={snippets.node}
              />
            )}
          </div>
        </section>
      )}
    </div>
  );
}
