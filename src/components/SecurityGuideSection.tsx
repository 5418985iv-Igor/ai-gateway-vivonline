import { useState } from 'react';
import { SECURITY_CHECKLIST } from '../data/defaults';
import { GatewayState, SecurityCheckItem } from '../types/gateway';
import { CodeBlock } from './CodeBlock';

interface SecurityGuideSectionProps {
  state: GatewayState;
  onToggleCheck: (id: string) => void;
}

type GuideTab = 'guide' | 'checklist';

export function SecurityGuideSection({
  state,
  onToggleCheck,
}: SecurityGuideSectionProps) {
  const { server, checkedSecurityIds, projects } = state;
  const [activeTab, setActiveTab] = useState<GuideTab>('guide');
  const [categoryFilter, setCategoryFilter] = useState<
    'Все' | SecurityCheckItem['category']
  >('Все');

  const filteredItems =
    categoryFilter === 'Все'
      ? SECURITY_CHECKLIST
      : SECURITY_CHECKLIST.filter((i) => i.category === categoryFilter);

  const completedCount = checkedSecurityIds.length;
  const totalCount = SECURITY_CHECKLIST.length;
  const pct = Math.round((completedCount / totalCount) * 100);

  const sampleProject = projects[0];
  const sampleAlias = sampleProject?.modelAlias || 'secretary-model';
  const sampleKeyAlias = sampleProject?.keyAlias || 'ai-secretary';

  const steps = [
    {
      num: '01',
      title: 'Неразрушающий аудит VDS и загрузка архива',
      desc: `Загрузите распакованную папку deploy/ в ${server.deployPath} на сервере ${server.serverIp}. Скрипт check-server.sh работает строго в режиме чтения: проверяет ОС, порты 80/443/${server.hostPort}/5432, контейнеры, сети, тома, DNS и результат nginx -t.`,
      code: `scp ai-gateway-vivonline-deploy.zip root@${server.serverIp}:/opt/\nssh root@${server.serverIp}\ncd /opt && unzip ai-gateway-vivonline-deploy.zip && mv deploy ${server.deployPath}\ncd ${server.deployPath} && chmod +x scripts/*.sh && chmod 644 litellm_config.yaml\n./scripts/check-server.sh ${server.hostPort}`,
    },
    {
      num: '02',
      title: 'Подготовка переменных окружения и секретов',
      desc: 'Скопируйте .env.example в .env, ограничьте права доступа и заполните сгенерированные ключи. LITELLM_SALT_KEY сохраните отдельно и не меняйте после первого запуска.',
      code: `cp .env.example .env\nchmod 600 .env\n\n# Сгенерируйте секреты (hex-символы безопасны для DATABASE_URL):\nopenssl rand -hex 24              # для POSTGRES_PASSWORD и UI_PASSWORD\necho "sk-$(openssl rand -hex 24)" # для LITELLM_MASTER_KEY\necho "sk-$(openssl rand -hex 24)" # для LITELLM_SALT_KEY\n\nnano .env   # вставьте DEEPSEEK_API_KEY, OPENAI_API_KEY и сгенерированные секреты`,
    },
    {
      num: '03',
      title: 'Запуск Docker-стека (изолированно от других контейнеров)',
      desc: `Будет создан только стек ${server.composeProject} (образ ${server.litellmImageTag}) с внутренней сетью для PostgreSQL и loopback-портом 127.0.0.1:${server.hostPort}. Скрипт не использует --remove-orphans и проверяет конфликты портов, контейнеров, сетей и томов.`,
      code: `./scripts/deploy.sh\ncurl -fsS http://127.0.0.1:${server.hostPort}/health/liveliness`,
    },
    {
      num: '04',
      title: 'Безопасная публикация через существующий Nginx и HTTPS',
      desc: `Настройте Basic Auth для админ-маршрутов, выпустите сертификат Let’s Encrypt для ${server.domain} и подключите отдельный server block без правки глобальной конфигурации Nginx и других сайтов.`,
      code: `sudo mkdir -p /var/www/certbot\nsudo htpasswd -c /etc/nginx/.htpasswd_ai_gateway admin\n\nsudo certbot certonly --webroot -w /var/www/certbot -d ${server.domain}\n\nsudo cp nginx/${server.domain}.conf /etc/nginx/sites-available/${server.domain}.conf\n# Укажите реальные IP/VPN администратора в allow ...; перед включением!\nsudo ln -s /etc/nginx/sites-available/${server.domain}.conf /etc/nginx/sites-enabled/\nsudo nginx -t && sudo systemctl reload nginx`,
    },
    {
      num: '05',
      title: 'Подключение нового проекта и выпуск виртуального ключа',
      desc: 'Мастер-ключ остаётся только на сервере. Для каждого проекта создаётся виртуальный ключ с лимитом бюджета, RPM/TPM и разрешёнными алиасами моделей. Просмотр списка не выводит полные ключи.',
      code: `./scripts/manage-keys.sh create ${sampleKeyAlias} ${sampleAlias} ${sampleProject?.maxBudgetUsd ?? 50} ${sampleProject?.budgetDuration ?? '30d'} ${sampleProject?.rpmLimit ?? 60} ${sampleProject?.tpmLimit ?? 100000}\n\n# Проверка списка ключей (безопасный вывод без секретов):\n./scripts/manage-keys.sh list`,
    },
    {
      num: '06',
      title: 'Ротация ключей, бэкап/восстановление PostgreSQL и обновление LiteLLM',
      desc: 'Операции выполняются строго в рамках стека проекта без влияния на другие сервисы VDS.',
      code: `# 1. Сменить модель для ${sampleAlias} без правки кода клиентов:\ndocker compose -p ${server.composeProject} -f docker-compose.yml restart litellm\n\n# 2. Ротация ключа (уникальный alias с UTC timestamp + случайным суффиксом):\n./scripts/manage-keys.sh rotate ${sampleKeyAlias} ${sampleAlias} ${sampleProject?.maxBudgetUsd ?? 50} ${sampleProject?.budgetDuration ?? '30d'} ${sampleProject?.rpmLimit ?? 60} ${sampleProject?.tpmLimit ?? 100000}\n#    после обновления .env клиента отзовите старый ключ по хэшу или alias:\n./scripts/manage-keys.sh revoke <token_hash_или_key_alias>\n\n# 3. Бэкап и восстановление PostgreSQL:\nmkdir -p backups && chmod 700 backups\ndocker exec ai-gateway-postgres sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' | gzip > "backups/litellm-$(date -u +%Y%m%dT%H%M%SZ).sql.gz"\n# Восстановление: gunzip -c backups/<file>.sql.gz | docker exec -i ai-gateway-postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB"'\n\n# 4. Безопасное обновление LiteLLM:\n#    сделайте бэкап БД -> проверьте release notes -> обновите тег в docker-compose.yml ->\ndocker compose -p ${server.composeProject} -f docker-compose.yml pull litellm\ndocker compose -p ${server.composeProject} -f docker-compose.yml up -d litellm`,
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#0F172A] md:text-[28px]">
            Безопасность и инструкции по запуску
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-slate-600">
            Пошаговый регламент безопасной публикации на VDS <span className="font-mono text-xs">{server.serverIp}</span> и контрольный чек-лист перед передачей ключей проектам.
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1 w-fit shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('guide')}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'guide'
                ? 'bg-white text-[#0F172A] shadow-sm'
                : 'text-slate-600 hover:text-[#0F172A]'
            }`}
          >
            Инструкция по запуску
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('checklist')}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
              activeTab === 'checklist'
                ? 'bg-white text-[#0F172A] shadow-sm'
                : 'text-slate-600 hover:text-[#0F172A]'
            }`}
          >
            Чек-лист ({completedCount}/{totalCount})
          </button>
        </div>
      </div>

      {activeTab === 'guide' ? (
        <div className="space-y-6">
          {steps.map((step) => (
            <section
              key={step.num}
              className="rounded-lg border border-[#E2E6EC] bg-white p-6 space-y-4"
            >
              <div>
                <h2 className="text-base font-semibold text-[#0F172A]">
                  {step.num}. {step.title}
                </h2>
                <p className="mt-1 max-w-3xl text-sm text-slate-600">{step.desc}</p>
              </div>
              <CodeBlock title="Терминал Linux VDS" code={step.code} />
            </section>
          ))}
        </div>
      ) : (
        <section className="rounded-lg border border-[#E2E6EC] bg-white">
          <div className="flex flex-col gap-4 border-b border-[#E2E6EC] px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1">
              <div className="text-sm font-semibold text-[#0F172A]">
                Готовность к промышленной эксплуатации: <span className="font-mono tabular-nums">{pct}%</span>
              </div>
              <div className="h-1.5 w-64 max-w-full overflow-hidden rounded-full bg-slate-100">
                <div
                  className="h-full bg-[#1D4ED8] transition-all duration-200"
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
              {(['Все', 'Сеть', 'Секреты', 'Доступ', 'Надёжность'] as const).map(
                (cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategoryFilter(cat)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                      categoryFilter === cat
                        ? 'bg-white text-[#0F172A] shadow-sm'
                        : 'text-slate-600 hover:text-[#0F172A]'
                    }`}
                  >
                    {cat}
                  </button>
                ),
              )}
            </div>
          </div>

          <div className="divide-y divide-[#E2E6EC]">
            {filteredItems.map((item) => {
              const checked = checkedSecurityIds.includes(item.id);
              return (
                <label
                  key={item.id}
                  className="flex cursor-pointer items-start gap-3.5 px-6 py-4 transition-colors hover:bg-slate-50/70"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => onToggleCheck(item.id)}
                    className="mt-1 h-4 w-4 shrink-0 rounded border-slate-300 text-[#1D4ED8] focus:ring-[#1D4ED8]"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span
                        className={`text-sm font-medium ${
                          checked
                            ? 'text-slate-400 line-through'
                            : 'text-[#0F172A]'
                        }`}
                      >
                        {item.title}
                      </span>
                      <span className="text-slate-300" aria-hidden="true">·</span>
                      <span className="text-xs text-slate-500">{item.category}</span>
                      {item.critical && (
                        <>
                          <span className="text-slate-300" aria-hidden="true">·</span>
                          <span className="text-xs font-medium text-[#B45309]">
                            Критично
                          </span>
                        </>
                      )}
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-slate-500">
                      {item.detail}
                    </p>
                  </div>
                </label>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
