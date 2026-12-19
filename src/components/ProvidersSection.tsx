import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { ProjectAlias, ProviderConfig } from '../types/gateway';

interface ProvidersSectionProps {
  providers: ProviderConfig[];
  projects: ProjectAlias[];
  onToggleProvider: (providerId: string) => void;
  onUpdateProvider: (providerId: string, patch: Partial<ProviderConfig>) => void;
  onToggleModel: (providerId: string, modelId: string) => void;
  onAddModel: (providerId: string, alias: string, litellmModelId: string, label: string, contextWindow: string) => void;
  onRemoveModel: (providerId: string, modelId: string) => void;
  onAddProvider: (provider: ProviderConfig) => void;
  onRemoveProvider: (providerId: string) => void;
}

export function ProvidersSection({
  providers,
  projects,
  onToggleProvider,
  onUpdateProvider,
  onToggleModel,
  onAddModel,
  onRemoveModel,
  onAddProvider,
  onRemoveProvider,
}: ProvidersSectionProps) {
  const [showAddForm, setShowAddForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newEnvVar, setNewEnvVar] = useState('');
  const [newApiBase, setNewApiBase] = useState('');
  const [newModelAlias, setNewModelAlias] = useState('');
  const [addingModelFor, setAddingModelFor] = useState<string | null>(null);
  const [modelDraft, setModelDraft] = useState({ alias: '', modelId: '', label: '', contextWindow: '128K' });

  const handleCreateProvider = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newEnvVar.trim() || !newApiBase.trim()) return;
    const slug = newName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '') || `provider-${Date.now()}`;
    const alias = newModelAlias.trim() || `${slug}-default`;

    onAddProvider({
      id: `${slug}-${Date.now().toString(36)}`,
      name: newName.trim(),
      type: 'openai-compatible',
      envVar: newEnvVar.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_'),
      apiBase: newApiBase.trim().replace(/\/$/, ''),
      enabled: true,
      description: 'Пользовательский OpenAI-совместимый провайдер.',
      models: [
        {
          id: `m-${Date.now()}`,
          alias,
          modelId: `openai/${alias}`,
          label: alias,
          contextWindow: '64K',
          enabled: true,
        },
      ],
    });

    setNewName('');
    setNewEnvVar('');
    setNewApiBase('');
    setNewModelAlias('');
    setShowAddForm(false);
  };

  const handleAddModelSubmit = (e: React.FormEvent, providerId: string) => {
    e.preventDefault();
    if (!modelDraft.alias.trim() || !modelDraft.modelId.trim()) return;
    onAddModel(
      providerId,
      modelDraft.alias.trim(),
      modelDraft.modelId.trim(),
      modelDraft.label.trim() || modelDraft.alias.trim(),
      modelDraft.contextWindow.trim() || '64K',
    );
    setModelDraft({ alias: '', modelId: '', label: '', contextWindow: '128K' });
    setAddingModelFor(null);
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A] md:text-[28px]">
            Провайдеры и модели
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-slate-600">
            Активные провайдеры — DeepSeek и OpenAI. Любого провайдера можно отключить или добавить нового — маршруты автоматически обновятся в <span className="font-mono text-xs">litellm_config.yaml</span>.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowAddForm((prev) => !prev)}
          className="inline-flex items-center gap-2 rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#1E40AF] whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="h-4 w-4" />
          Добавить провайдера
        </button>
      </div>

      {showAddForm && (
        <form
          onSubmit={handleCreateProvider}
          className="rounded-lg border border-[#E2E6EC] bg-white p-6 space-y-5"
        >
          <div>
            <h2 className="text-base font-semibold text-[#0F172A]">
              Новый OpenAI-совместимый провайдер
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Подходит для self-hosted vLLM, Ollama, Qwen, YandexGPT, GigaChat, Together и любых прокси с API <span className="font-mono">/v1/chat/completions</span>.
            </p>
          </div>
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-slate-700">Название</span>
              <input
                type="text"
                required
                placeholder="Например, Qwen Cloud"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                className="w-full rounded-lg border border-[#E2E6EC] px-3 py-2 text-sm text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/15"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-slate-700">Переменная ключа (.env)</span>
              <input
                type="text"
                required
                placeholder="QWEN_API_KEY"
                value={newEnvVar}
                onChange={(e) => setNewEnvVar(e.target.value)}
                className="w-full rounded-lg border border-[#E2E6EC] px-3 py-2 font-mono text-sm text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/15"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-slate-700">API Base URL</span>
              <input
                type="url"
                required
                placeholder="https://dashscope.aliyuncs.com/compatible-mode/v1"
                value={newApiBase}
                onChange={(e) => setNewApiBase(e.target.value)}
                className="w-full rounded-lg border border-[#E2E6EC] px-3 py-2 font-mono text-sm text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/15"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-slate-700">Первая модель (алиас)</span>
              <input
                type="text"
                placeholder="qwen-plus"
                value={newModelAlias}
                onChange={(e) => setNewModelAlias(e.target.value)}
                className="w-full rounded-lg border border-[#E2E6EC] px-3 py-2 font-mono text-sm text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/15"
              />
            </label>
          </div>
          <div className="flex items-center justify-end gap-2">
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
              Сохранить провайдера
            </button>
          </div>
        </form>
      )}

      <div className="space-y-6">
        {providers
          .filter((provider) => !provider.hidden)
          .map((provider) => {
          const affectedProjects = projects.filter(
            (p) => p.active && p.primaryProviderId === provider.id,
          );
          const isBuiltIn = provider.id === 'deepseek' || provider.id === 'openai';

          return (
            <section
              key={provider.id}
              className="overflow-hidden rounded-lg border border-[#E2E6EC] bg-white"
            >
              <div className="flex flex-col gap-4 border-b border-[#E2E6EC] px-6 py-4 md:flex-row md:items-center md:justify-between">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <h2 className="text-base font-semibold text-[#0F172A]">
                      {provider.name}
                    </h2>
                    <span className="text-slate-300" aria-hidden="true">·</span>
                    <span
                      className={`text-xs font-semibold ${
                        provider.enabled ? 'text-[#15803D]' : 'text-slate-500'
                      }`}
                    >
                      {provider.enabled ? 'Активен' : 'Отключён'}
                    </span>
                    <span className="text-slate-300" aria-hidden="true">·</span>
                    <span className="font-mono text-xs text-slate-500">
                      os.environ/{provider.envVar}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500">{provider.description}</p>
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => onToggleProvider(provider.id)}
                    className={`rounded-lg border px-3.5 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      provider.enabled
                        ? 'border-[#E2E6EC] bg-white text-slate-700 hover:bg-slate-50'
                        : 'border-[#15803D] bg-[#15803D] text-white hover:bg-[#166534]'
                    }`}
                  >
                    {provider.enabled ? 'Отключить провайдера' : 'Включить провайдера'}
                  </button>
                  {!isBuiltIn && (
                    <button
                      type="button"
                      onClick={() => onRemoveProvider(provider.id)}
                      className="rounded-lg border border-[#E2E6EC] p-2 text-slate-500 hover:border-red-200 hover:bg-red-50 hover:text-red-700 cursor-pointer"
                      aria-label={`Удалить провайдера ${provider.name}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>

              {!provider.enabled && affectedProjects.length > 0 && (
                <div className="border-b border-amber-200 bg-amber-50 px-6 py-3 text-xs text-amber-900">
                  Внимание: провайдер отключён, но указан основным для проектов{' '}
                  <span className="font-semibold">
                    {affectedProjects.map((p) => p.projectName).join(', ')}
                  </span>
                  . Переназначьте их основную модель в разделе «Проекты и алиасы».
                </div>
              )}

              <div className="grid gap-4 border-b border-[#E2E6EC] px-6 py-4 md:grid-cols-2">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-500">API Base URL</span>
                  <input
                    type="text"
                    value={provider.apiBase}
                    onChange={(e) =>
                      onUpdateProvider(provider.id, { apiBase: e.target.value })
                    }
                    className="w-full rounded-lg border border-[#E2E6EC] px-3 py-1.5 font-mono text-xs text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/15"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-500">Переменная окружения для ключа</span>
                  <input
                    type="text"
                    value={provider.envVar}
                    onChange={(e) =>
                      onUpdateProvider(provider.id, {
                        envVar: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_'),
                      })
                    }
                    className="w-full rounded-lg border border-[#E2E6EC] px-3 py-1.5 font-mono text-xs text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/15"
                  />
                </label>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-[#E2E6EC] bg-slate-50/70 text-xs font-semibold text-slate-500">
                      <th className="px-6 py-2.5">Модель</th>
                      <th className="px-4 py-2.5">Алиас</th>
                      <th className="px-4 py-2.5">Идентификатор LiteLLM</th>
                      <th className="px-4 py-2.5 text-right">Контекст</th>
                      <th className="px-4 py-2.5">Состояние</th>
                      <th className="px-6 py-2.5 text-right">Действия</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E6EC]">
                    {provider.models.map((model) => (
                      <tr key={model.id} className="hover:bg-slate-50/60">
                        <td className="px-6 py-3 font-medium text-[#0F172A] whitespace-nowrap">
                          {model.label}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-slate-700 whitespace-nowrap">
                          {model.alias}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-slate-500 whitespace-nowrap">
                          {model.modelId}
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                          {model.contextWindow}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span
                            className={`text-xs font-medium ${
                              provider.enabled && model.enabled
                                ? 'text-[#15803D]'
                                : 'text-slate-400'
                            }`}
                          >
                            {!provider.enabled
                              ? 'Недоступна'
                              : model.enabled
                                ? 'Включена'
                                : 'Выключена'}
                          </span>
                        </td>
                        <td className="px-6 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-3">
                            <button
                              type="button"
                              onClick={() => onToggleModel(provider.id, model.id)}
                              className="text-xs font-medium text-[#1D4ED8] hover:underline cursor-pointer"
                            >
                              {model.enabled ? 'Выключить' : 'Включить'}
                            </button>
                            {provider.models.length > 1 && (
                              <button
                                type="button"
                                onClick={() => onRemoveModel(provider.id, model.id)}
                                className="text-xs font-medium text-slate-400 hover:text-red-700 cursor-pointer"
                              >
                                Удалить
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="border-t border-[#E2E6EC] px-6 py-3 bg-slate-50/40">
                {addingModelFor === provider.id ? (
                  <form
                    onSubmit={(e) => handleAddModelSubmit(e, provider.id)}
                    className="grid gap-3 md:grid-cols-5 items-end"
                  >
                    <input
                      type="text"
                      required
                      placeholder="Название"
                      value={modelDraft.label}
                      onChange={(e) =>
                        setModelDraft((d) => ({ ...d, label: e.target.value }))
                      }
                      className="rounded-md border border-[#E2E6EC] bg-white px-2.5 py-1.5 text-xs"
                    />
                    <input
                      type="text"
                      required
                      placeholder="Алиас (gpt-4.1)"
                      value={modelDraft.alias}
                      onChange={(e) =>
                        setModelDraft((d) => ({ ...d, alias: e.target.value }))
                      }
                      className="rounded-md border border-[#E2E6EC] bg-white px-2.5 py-1.5 font-mono text-xs"
                    />
                    <input
                      type="text"
                      required
                      placeholder="deepseek/deepseek-chat"
                      value={modelDraft.modelId}
                      onChange={(e) =>
                        setModelDraft((d) => ({ ...d, modelId: e.target.value }))
                      }
                      className="rounded-md border border-[#E2E6EC] bg-white px-2.5 py-1.5 font-mono text-xs"
                    />
                    <input
                      type="text"
                      placeholder="Контекст (128K)"
                      value={modelDraft.contextWindow}
                      onChange={(e) =>
                        setModelDraft((d) => ({ ...d, contextWindow: e.target.value }))
                      }
                      className="rounded-md border border-[#E2E6EC] bg-white px-2.5 py-1.5 font-mono text-xs"
                    />
                    <div className="flex items-center gap-2">
                      <button
                        type="submit"
                        className="rounded-md bg-[#1D4ED8] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1E40AF] cursor-pointer"
                      >
                        Добавить
                      </button>
                      <button
                        type="button"
                        onClick={() => setAddingModelFor(null)}
                        className="rounded-md border border-[#E2E6EC] bg-white px-2.5 py-1.5 text-xs text-slate-600 cursor-pointer"
                      >
                        Отмена
                      </button>
                    </div>
                  </form>
                ) : (
                  <button
                    type="button"
                    onClick={() => setAddingModelFor(provider.id)}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-[#1D4ED8] hover:underline cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Добавить модель к {provider.name}
                  </button>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
