import { useEffect, useMemo, useState } from 'react';
import { Download, Menu } from 'lucide-react';
import { DEFAULT_GATEWAY_STATE, SECURITY_CHECKLIST } from './data/defaults';
import {
  GatewayState,
  NavSection,
  ProjectAlias,
  ProviderConfig,
  ServerSettings,
} from './types/gateway';
import { generateAllFiles } from './utils/generators';
import { downloadBundleZip } from './utils/archive';
import { Sidebar } from './components/Sidebar';
import { OverviewSection } from './components/OverviewSection';
import { ProvidersSection } from './components/ProvidersSection';
import { ProjectsSection } from './components/ProjectsSection';
import { FilesSection } from './components/FilesSection';
import { SecurityGuideSection } from './components/SecurityGuideSection';

const STORAGE_KEY = 'vivonline_ai_gateway_state_v1';

const SECTION_LABELS: Record<NavSection, string> = {
  overview: 'Архитектура и сервер',
  providers: 'Провайдеры и модели',
  projects: 'Проекты и алиасы',
  files: 'Конфиги и экспорт',
  security: 'Безопасность и запуск',
};

function enforceComplianceMigration(state: GatewayState): GatewayState {
  const hiddenIds = new Set(['openai']);
  const providers = state.providers.map((p) => {
    if (!hiddenIds.has(p.id)) return p;
    return {
      ...p,
      enabled: false,
      hidden: true,
      description: 'Временно отключён для соблюдения территориальных ограничений.',
      models: p.models.map((m) => ({ ...m, enabled: false })),
    };
  });

  const hiddenAliases = new Set(
    providers
      .filter((p) => p.hidden)
      .flatMap((p) => p.models.map((m) => m.alias)),
  );

  const projects = state.projects.map((proj) => {
    const usesHiddenPrimary =
      hiddenIds.has(proj.primaryProviderId) || proj.primaryModel.startsWith('openai/');
    const fallbackModel =
      proj.modelAlias === 'analytics-model'
        ? 'deepseek/deepseek-reasoner'
        : 'deepseek/deepseek-chat';
    return {
      ...proj,
      primaryProviderId: usesHiddenPrimary ? 'deepseek' : proj.primaryProviderId,
      primaryModel: usesHiddenPrimary ? fallbackModel : proj.primaryModel,
      fallbackAlias: hiddenAliases.has(proj.fallbackAlias) ? '' : proj.fallbackAlias,
    };
  });

  const floatingTagPattern = /:(main-stable|main-latest|latest)$/;
  const server: ServerSettings = floatingTagPattern.test(state.server.litellmImageTag)
    ? {
        ...state.server,
        litellmImageTag: DEFAULT_GATEWAY_STATE.server.litellmImageTag,
      }
    : state.server;

  return { ...state, server, providers, projects };
}

function loadInitialState(): GatewayState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_GATEWAY_STATE;
    const parsed = JSON.parse(raw) as Partial<GatewayState>;
    if (!parsed.server || !Array.isArray(parsed.providers) || !Array.isArray(parsed.projects)) {
      return DEFAULT_GATEWAY_STATE;
    }
    return enforceComplianceMigration({
      server: { ...DEFAULT_GATEWAY_STATE.server, ...parsed.server },
      providers: parsed.providers,
      projects: parsed.projects,
      checkedSecurityIds: Array.isArray(parsed.checkedSecurityIds)
        ? parsed.checkedSecurityIds
        : DEFAULT_GATEWAY_STATE.checkedSecurityIds,
    });
  } catch {
    return DEFAULT_GATEWAY_STATE;
  }
}

export default function App() {
  const [state, setState] = useState<GatewayState>(() => loadInitialState());
  const [activeSection, setActiveSection] = useState<NavSection>('overview');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage quota errors
    }
  }, [state]);

  const showNotice = (text: string, kind: 'ok' | 'error' = 'ok') => {
    setNotice({ kind, text });
    window.setTimeout(() => {
      setNotice((current) => (current?.text === text ? null : current));
    }, 3200);
  };

  const generatedFiles = useMemo(() => generateAllFiles(state), [state]);

  const handleUpdateServer = (patch: Partial<ServerSettings>) => {
    setState((prev) => ({ ...prev, server: { ...prev.server, ...patch } }));
  };

  const handleToggleProvider = (providerId: string) => {
    setState((prev) => ({
      ...prev,
      providers: prev.providers.map((p) =>
        p.id === providerId ? { ...p, enabled: !p.enabled } : p,
      ),
    }));
  };

  const handleUpdateProvider = (providerId: string, patch: Partial<ProviderConfig>) => {
    setState((prev) => ({
      ...prev,
      providers: prev.providers.map((p) =>
        p.id === providerId ? { ...p, ...patch } : p,
      ),
    }));
  };

  const handleToggleModel = (providerId: string, modelId: string) => {
    setState((prev) => ({
      ...prev,
      providers: prev.providers.map((p) =>
        p.id === providerId
          ? {
              ...p,
              models: p.models.map((m) =>
                m.id === modelId ? { ...m, enabled: !m.enabled } : m,
              ),
            }
          : p,
      ),
    }));
  };

  const handleAddModel = (
    providerId: string,
    alias: string,
    modelId: string,
    label: string,
    contextWindow: string,
  ) => {
    setState((prev) => ({
      ...prev,
      providers: prev.providers.map((p) =>
        p.id === providerId
          ? {
              ...p,
              models: [
                ...p.models,
                {
                  id: `m-${Date.now().toString(36)}`,
                  alias,
                  modelId,
                  label,
                  contextWindow,
                  enabled: true,
                },
              ],
            }
          : p,
      ),
    }));
    showNotice(`Модель ${alias} добавлена`);
  };

  const handleRemoveModel = (providerId: string, modelId: string) => {
    setState((prev) => ({
      ...prev,
      providers: prev.providers.map((p) =>
        p.id === providerId
          ? { ...p, models: p.models.filter((m) => m.id !== modelId) }
          : p,
      ),
    }));
  };

  const handleAddProvider = (provider: ProviderConfig) => {
    setState((prev) => ({
      ...prev,
      providers: [...prev.providers, provider],
    }));
    showNotice(`Провайдер «${provider.name}» добавлен`);
  };

  const handleRemoveProvider = (providerId: string) => {
    setState((prev) => ({
      ...prev,
      providers: prev.providers.filter((p) => p.id !== providerId),
    }));
  };

  const handleAddProject = (project: ProjectAlias) => {
    setState((prev) => ({ ...prev, projects: [...prev.projects, project] }));
    showNotice(`Проект «${project.projectName}» добавлен`);
  };

  const handleUpdateProject = (id: string, patch: Partial<ProjectAlias>) => {
    setState((prev) => ({
      ...prev,
      projects: prev.projects.map((p) => (p.id === id ? { ...p, ...patch } : p)),
    }));
  };

  const handleDeleteProject = (id: string) => {
    setState((prev) => ({
      ...prev,
      projects: prev.projects.filter((p) => p.id !== id),
    }));
  };

  const handleToggleSecurityCheck = (id: string) => {
    setState((prev) => {
      const exists = prev.checkedSecurityIds.includes(id);
      return {
        ...prev,
        checkedSecurityIds: exists
          ? prev.checkedSecurityIds.filter((x) => x !== id)
          : [...prev.checkedSecurityIds, id],
      };
    });
  };

  const handleResetDefaults = () => {
    setState(DEFAULT_GATEWAY_STATE);
    showNotice('Конфигурация сброшена к исходным параметрам vivonline.ru');
  };

  const handleDownloadArchive = async () => {
    setIsExporting(true);
    try {
      await downloadBundleZip(generatedFiles, 'ai-gateway-vivonline-deploy.zip');
      showNotice('Архив ai-gateway-vivonline-deploy.zip сформирован');
    } catch {
      showNotice('Не удалось сформировать ZIP-архив', 'error');
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F6F7F9] text-[#0F172A]">
      <Sidebar
        activeSection={activeSection}
        onSelect={setActiveSection}
        domain={state.server.domain}
        serverIp={state.server.serverIp}
        securityProgress={{
          done: state.checkedSecurityIds.length,
          total: SECURITY_CHECKLIST.length,
        }}
        isOpen={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        onResetDefaults={handleResetDefaults}
      />

      <div className="lg:pl-64 flex min-h-screen flex-col">
        <header className="sticky top-0 z-10 flex h-16 items-center justify-between gap-4 border-b border-[#E2E6EC] bg-white px-4 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 hover:text-[#0F172A] lg:hidden cursor-pointer"
              aria-label="Открыть меню"
            >
              <Menu className="h-5 w-5" />
            </button>
            <nav
              aria-label="Путь раздела"
              className="flex min-w-0 items-center gap-2 text-sm text-slate-500"
            >
              <span className="hidden sm:inline truncate">{state.server.domain}</span>
              <span className="hidden sm:inline text-slate-300" aria-hidden="true">/</span>
              <span className="truncate font-semibold text-[#0F172A]">
                {SECTION_LABELS[activeSection]}
              </span>
            </nav>
          </div>

          <button
            type="button"
            onClick={handleDownloadArchive}
            disabled={isExporting}
            className="inline-flex items-center gap-2 rounded-lg bg-[#1D4ED8] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#1E40AF] disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            {isExporting ? 'Сборка...' : 'Скачать архив .zip'}
          </button>
        </header>

        <main className="mx-auto w-full max-w-[1200px] flex-1 px-4 py-8 sm:px-6 lg:px-8">
          {notice && (
            <div
              role="status"
              className={`mb-6 rounded-lg border px-4 py-3 text-xs font-medium ${
                notice.kind === 'error'
                  ? 'border-red-200 bg-red-50 text-red-800'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-800'
              }`}
            >
              {notice.text}
            </div>
          )}

          {activeSection === 'overview' && (
            <OverviewSection
              state={state}
              onUpdateServer={handleUpdateServer}
              onNavigate={setActiveSection}
            />
          )}

          {activeSection === 'providers' && (
            <ProvidersSection
              providers={state.providers}
              projects={state.projects}
              onToggleProvider={handleToggleProvider}
              onUpdateProvider={handleUpdateProvider}
              onToggleModel={handleToggleModel}
              onAddModel={handleAddModel}
              onRemoveModel={handleRemoveModel}
              onAddProvider={handleAddProvider}
              onRemoveProvider={handleRemoveProvider}
            />
          )}

          {activeSection === 'projects' && (
            <ProjectsSection
              state={state}
              onAddProject={handleAddProject}
              onUpdateProject={handleUpdateProject}
              onDeleteProject={handleDeleteProject}
            />
          )}

          {activeSection === 'files' && (
            <FilesSection
              files={generatedFiles}
              onDownloadArchive={handleDownloadArchive}
              isExporting={isExporting}
            />
          )}

          {activeSection === 'security' && (
            <SecurityGuideSection
              state={state}
              onToggleCheck={handleToggleSecurityCheck}
            />
          )}
        </main>
      </div>
    </div>
  );
}
