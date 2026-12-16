import { ArrowRight } from 'lucide-react';
import { GatewayState, NavSection, ServerSettings } from '../types/gateway';

interface OverviewSectionProps {
  state: GatewayState;
  onUpdateServer: (patch: Partial<ServerSettings>) => void;
  onNavigate: (section: NavSection) => void;
}

export function OverviewSection({
  state,
  onUpdateServer,
  onNavigate,
}: OverviewSectionProps) {
  const { server, providers, projects, checkedSecurityIds } = state;
  const visibleProviders = providers.filter((p) => !p.hidden);
  const activeProviders = visibleProviders.filter((p) => p.enabled);
  const activeProjects = projects.filter((p) => p.active);
  const activeModelsCount = activeProviders.reduce(
    (sum, p) => sum + p.models.filter((m) => m.enabled).length,
    0,
  );
  const privacyProtected = !server.storePromptsInDb && server.turnOffMessageLogging;

  return (
    <div className="space-y-8">
      <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A] md:text-[28px]">
            Архитектура шлюза и параметры VDS
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-slate-600">
            Единый OpenAI-совместимый прокси на базе LiteLLM для корпоративных приложений. Все изменения параметров мгновенно обновляют Docker Compose, конфигурацию моделей, Nginx и скрипты развёртывания.
          </p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('files')}
            className="inline-flex items-center gap-2 rounded-lg border border-[#E2E6EC] bg-white px-4 py-2 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Открыть файлы деплоя
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Сводные показатели в одной чистой строке с разделителями */}
      <div className="grid grid-cols-2 divide-y divide-[#E2E6EC] rounded-lg border border-[#E2E6EC] bg-white sm:grid-cols-4 sm:divide-x sm:divide-y-0">
        <div className="p-5">
          <div className="text-xs font-medium text-slate-500">Активные провайдеры</div>
          <div className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-[#0F172A]">
            {activeProviders.length} / {visibleProviders.length}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            Моделей доступно: {activeModelsCount}
          </div>
        </div>
        <div className="p-5">
          <div className="text-xs font-medium text-slate-500">Проектные алиасы</div>
          <div className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-[#0F172A]">
            {activeProjects.length}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            Смена модели без правок кода
          </div>
        </div>
        <div className="p-5">
          <div className="text-xs font-medium text-slate-500">Порты PostgreSQL наружу</div>
          <div className="mt-1.5 font-mono text-2xl font-semibold tabular-nums text-[#15803D]">
            0
          </div>
          <div className="mt-1 text-xs text-slate-500">
            Сеть internal: true
          </div>
        </div>
        <div className="p-5">
          <div className="text-xs font-medium text-slate-500">Приватность логов</div>
          <div
            className={`mt-1.5 text-lg font-semibold ${
              privacyProtected ? 'text-[#15803D]' : 'text-[#B45309]'
            }`}
          >
            {privacyProtected ? 'Защищено' : 'Внимание'}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            Чек-лист: {checkedSecurityIds.length} / 12 выполнено
          </div>
        </div>
      </div>

      {/* Схема маршрутизации */}
      <section className="rounded-lg border border-[#E2E6EC] bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E6EC] px-6 py-4">
          <h2 className="text-base font-semibold text-[#0F172A]">
            Схема сетевой изоляции и маршрутизации
          </h2>
          <span className="font-mono text-xs text-slate-500">
            https://{server.domain}/v1 · {server.serverIp}
          </span>
        </div>
        <div className="overflow-x-auto p-6">
          <div className="min-w-[820px]">
            <svg
              viewBox="0 0 920 260"
              className="h-auto w-full"
              role="img"
              aria-label="Архитектура корпоративного AI Gateway"
            >
              <defs>
                <marker
                  id="arrow"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#64748B" />
                </marker>
                <marker
                  id="arrowBlue"
                  viewBox="0 0 10 10"
                  refX="8"
                  refY="5"
                  markerWidth="6"
                  markerHeight="6"
                  orient="auto-start-reverse"
                >
                  <path d="M 0 1 L 10 5 L 0 9 z" fill="#1D4ED8" />
                </marker>
              </defs>

              {/* Зона существующего Docker на VDS */}
              <rect
                x="390"
                y="12"
                width="310"
                height="236"
                rx="8"
                fill="#F8FAFC"
                stroke="#CBD5E1"
                strokeDasharray="5 4"
              />
              <text x="406" y="34" fontSize="11" fontWeight="600" fill="#475569">
                Изолированный стек: {server.composeProject}
              </text>

              {/* Зона internal: true */}
              <rect
                x="408"
                y="152"
                width="274"
                height="80"
                rx="6"
                fill="#F1F5F9"
                stroke="#CBD5E1"
              />
              <text x="422" y="172" fontSize="10" fontWeight="600" fill="#64748B">
                Внутренняя сеть (internal: true, без доступа извне)
              </text>

              {/* Клиентские приложения РФ */}
              <rect x="10" y="54" width="166" height="106" rx="8" fill="#FFFFFF" stroke="#CBD5E1" />
              <text x="26" y="80" fontSize="13" fontWeight="700" fill="#0F172A">
                Приложения РФ
              </text>
              <text x="26" y="102" fontSize="11" fill="#475569">
                AI Secretary
              </text>
              <text x="26" y="120" fontSize="11" fill="#475569">
                Документы · Аналитика
              </text>
              <text x="26" y="142" fontSize="10" fontFamily="JetBrains Mono" fill="#64748B">
                Виртуальные ключи
              </text>

              {/* Nginx */}
              <rect x="218" y="48" width="136" height="118" rx="8" fill="#FFFFFF" stroke="#1D4ED8" strokeWidth="1.5" />
              <text x="234" y="76" fontSize="13" fontWeight="700" fill="#1D4ED8">
                Nginx HTTPS
              </text>
              <text x="234" y="98" fontSize="11" fill="#334155">
                TLS 1.2 / 1.3 · 443
              </text>
              <text x="234" y="116" fontSize="11" fill="#475569">
                /v1/ · {server.nginxRateLimitRps} req/s
              </text>
              <text x="234" y="134" fontSize="11" fill="#475569">
                /ui закрыт IP + Auth
              </text>
              <text x="234" y="152" fontSize="10" fontFamily="JetBrains Mono" fill="#64748B">
                → 127.0.0.1:{server.hostPort}
              </text>

              {/* LiteLLM Proxy */}
              <rect x="422" y="54" width="246" height="78" rx="8" fill="#FFFFFF" stroke="#0F172A" strokeWidth="1.5" />
              <text x="438" y="80" fontSize="13" fontWeight="700" fill="#0F172A">
                LiteLLM Proxy
              </text>
              <text x="438" y="100" fontSize="11" fill="#475569">
                Роутинг алиасов · Лимиты · Fallback
              </text>
              <text x="438" y="118" fontSize="10" fontFamily="JetBrains Mono" fill="#64748B">
                workers={server.workers} · без записи промптов
              </text>

              {/* PostgreSQL */}
              <rect x="422" y="182" width="246" height="40" rx="6" fill="#FFFFFF" stroke="#94A3B8" />
              <text x="438" y="206" fontSize="12" fontWeight="600" fill="#0F172A">
                PostgreSQL 16 (ключей, бюджетов и учёта)
              </text>

              {/* Провайдеры справа */}
              {visibleProviders.slice(0, 3).map((provider, idx) => {
                const y = 66 + idx * 72;
                const strokeColor = provider.enabled ? '#0F172A' : '#CBD5E1';
                const textColor = provider.enabled ? '#0F172A' : '#94A3B8';
                return (
                  <g key={provider.id}>
                    <rect
                      x="742"
                      y={y}
                      width="168"
                      height="56"
                      rx="8"
                      fill={provider.enabled ? '#FFFFFF' : '#F8FAFC'}
                      stroke={strokeColor}
                      strokeDasharray={provider.enabled ? undefined : '4 3'}
                    />
                    <text x="758" y={y + 24} fontSize="13" fontWeight="700" fill={textColor}>
                      {provider.name}
                    </text>
                    <text x="758" y={y + 42} fontSize="10.5" fill={provider.enabled ? '#475569' : '#94A3B8'}>
                      {provider.enabled
                        ? `Активен · моделей: ${provider.models.filter((m) => m.enabled).length}`
                        : 'Отключён'}
                    </text>
                    <line
                      x1="668"
                      y1="93"
                      x2="740"
                      y2={y + 28}
                      stroke={provider.enabled ? '#1D4ED8' : '#CBD5E1'}
                      strokeWidth="1.5"
                      strokeDasharray={provider.enabled ? undefined : '4 4'}
                      markerEnd={provider.enabled ? 'url(#arrowBlue)' : undefined}
                    />
                  </g>
                );
              })}

              {/* Стрелки потока */}
              <line
                x1="176"
                y1="107"
                x2="216"
                y2="107"
                stroke="#1D4ED8"
                strokeWidth="1.8"
                markerEnd="url(#arrowBlue)"
              />
              <line
                x1="354"
                y1="93"
                x2="420"
                y2="93"
                stroke="#1D4ED8"
                strokeWidth="1.8"
                markerEnd="url(#arrowBlue)"
              />
              <line
                x1="545"
                y1="132"
                x2="545"
                y2="180"
                stroke="#64748B"
                strokeWidth="1.5"
                markerEnd="url(#arrow)"
              />
            </svg>
          </div>
          <p className="mt-3 text-xs text-slate-500">
            Примечание: существующие Docker-контейнеры на сервере {server.serverIp} работают в собственных сетях и не затрагиваются.
          </p>
        </div>
      </section>

      {/* Параметры сервера и безопасности */}
      <section className="rounded-lg border border-[#E2E6EC] bg-white">
        <div className="border-b border-[#E2E6EC] px-6 py-4">
          <h2 className="text-base font-semibold text-[#0F172A]">
            Параметры сервера, Nginx и журналирования
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            Значения подставляются в docker-compose.yml, litellm_config.yaml, nginx и bash-скрипты.
          </p>
        </div>

        <div className="grid gap-6 p-6 md:grid-cols-2 lg:grid-cols-3">
          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-slate-700">IP-адрес VDS</span>
            <input
              type="text"
              value={server.serverIp}
              onChange={(e) => onUpdateServer({ serverIp: e.target.value })}
              className="w-full rounded-lg border border-[#E2E6EC] px-3 py-2 font-mono text-sm text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/15"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-slate-700">Домен API Gateway</span>
            <input
              type="text"
              value={server.domain}
              onChange={(e) => onUpdateServer({ domain: e.target.value })}
              className="w-full rounded-lg border border-[#E2E6EC] px-3 py-2 font-mono text-sm text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/15"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-slate-700">Директория на сервере</span>
            <input
              type="text"
              value={server.deployPath}
              onChange={(e) => onUpdateServer({ deployPath: e.target.value })}
              className="w-full rounded-lg border border-[#E2E6EC] px-3 py-2 font-mono text-sm text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/15"
            />
          </label>

          <label className="block space-y-1.5 md:col-span-2 lg:col-span-3">
            <span className="text-xs font-semibold text-slate-700">
              Закреплённый Docker-образ LiteLLM (не используйте плавающий тег main-stable)
            </span>
            <input
              type="text"
              value={server.litellmImageTag}
              onChange={(e) => onUpdateServer({ litellmImageTag: e.target.value.trim() })}
              className="w-full rounded-lg border border-[#E2E6EC] px-3 py-2 font-mono text-sm text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/15"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-slate-700">Локальный порт (127.0.0.1)</span>
            <input
              type="number"
              min={1024}
              max={65535}
              value={server.hostPort}
              onChange={(e) =>
                onUpdateServer({ hostPort: Number(e.target.value) || 4000 })
              }
              className="w-full rounded-lg border border-[#E2E6EC] px-3 py-2 font-mono text-sm tabular-nums text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/15"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-slate-700">Workers LiteLLM</span>
            <input
              type="number"
              min={1}
              max={16}
              value={server.workers}
              onChange={(e) =>
                onUpdateServer({ workers: Math.max(1, Number(e.target.value) || 2) })
              }
              className="w-full rounded-lg border border-[#E2E6EC] px-3 py-2 font-mono text-sm tabular-nums text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/15"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-semibold text-slate-700">Лимит Nginx (req/s)</span>
            <input
              type="number"
              min={1}
              max={500}
              value={server.nginxRateLimitRps}
              onChange={(e) =>
                onUpdateServer({
                  nginxRateLimitRps: Math.max(1, Number(e.target.value) || 20),
                })
              }
              className="w-full rounded-lg border border-[#E2E6EC] px-3 py-2 font-mono text-sm tabular-nums text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/15"
            />
          </label>

          <label className="block space-y-1.5 md:col-span-2 lg:col-span-1">
            <span className="text-xs font-semibold text-slate-700">
              Разрешённые IP для админки /ui
            </span>
            <input
              type="text"
              placeholder="127.0.0.1, 203.0.113.10"
              value={server.adminAllowedIps}
              onChange={(e) => onUpdateServer({ adminAllowedIps: e.target.value })}
              className="w-full rounded-lg border border-[#E2E6EC] px-3 py-2 font-mono text-sm text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/15"
            />
          </label>

          <label className="block space-y-1.5 md:col-span-2">
            <span className="text-xs font-semibold text-slate-700">
              Allowlist IP для клиентских приложений (/v1/, опционально)
            </span>
            <input
              type="text"
              placeholder="Оставьте пустым для доступа по виртуальному ключу или укажите IP через запятую"
              value={server.clientAllowedIps}
              onChange={(e) => onUpdateServer({ clientAllowedIps: e.target.value })}
              className="w-full rounded-lg border border-[#E2E6EC] px-3 py-2 font-mono text-sm text-[#0F172A] focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/15"
            />
          </label>
        </div>

        <div className="grid gap-4 border-t border-[#E2E6EC] px-6 py-4 md:grid-cols-3">
          <label className="flex items-start gap-2.5 text-sm text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={server.enableBasicAuth}
              onChange={(e) => onUpdateServer({ enableBasicAuth: e.target.checked })}
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#1D4ED8] focus:ring-[#1D4ED8]"
            />
            <span>
              <span className="block font-medium text-[#0F172A]">Basic Auth на /ui</span>
              <span className="text-xs text-slate-500">Дополнительный рубеж в Nginx</span>
            </span>
          </label>

          <label className="flex items-start gap-2.5 text-sm text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={server.turnOffMessageLogging}
              onChange={(e) =>
                onUpdateServer({ turnOffMessageLogging: e.target.checked })
              }
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#1D4ED8] focus:ring-[#1D4ED8]"
            />
            <span>
              <span className="block font-medium text-[#0F172A]">
                Без тел запросов в логах
              </span>
              <span className="text-xs text-slate-500">turn_off_message_logging</span>
            </span>
          </label>

          <label className="flex items-start gap-2.5 text-sm text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={!server.storePromptsInDb}
              onChange={(e) =>
                onUpdateServer({ storePromptsInDb: !e.target.checked })
              }
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#1D4ED8] focus:ring-[#1D4ED8]"
            />
            <span>
              <span className="block font-medium text-[#0F172A]">
                Без промптов в PostgreSQL
              </span>
              <span className="text-xs text-slate-500">store_prompts_in_spend_logs: false</span>
            </span>
          </label>
        </div>
      </section>
    </div>
  );
}
