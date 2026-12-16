export type NavSection =
  | 'overview'
  | 'providers'
  | 'projects'
  | 'files'
  | 'security';

export interface ProviderModel {
  id: string;
  modelId: string; // LiteLLM model string, e.g. deepseek/deepseek-chat
  alias: string; // Direct alias, e.g. deepseek-chat
  label: string;
  contextWindow: string;
  enabled: boolean;
}

export interface ProviderConfig {
  id: string;
  name: string;
  type: 'deepseek' | 'openai' | 'openai-compatible';
  envVar: string;
  apiBase: string;
  enabled: boolean;
  hidden?: boolean;
  description: string;
  models: ProviderModel[];
}

export interface ProjectAlias {
  id: string;
  projectName: string;
  keyAlias: string;
  modelAlias: string; // e.g. secretary-model
  description: string;
  primaryModel: string; // matches a ProviderModel.modelId
  primaryProviderId: string;
  fallbackAlias: string; // matches another model alias or direct alias, or ''
  maxBudgetUsd: number;
  budgetDuration: '1d' | '7d' | '30d';
  rpmLimit: number;
  tpmLimit: number;
  timeoutSec: number;
  active: boolean;
}

export interface ServerSettings {
  serverIp: string;
  domain: string;
  composeProject: string;
  hostPort: number;
  workers: number;
  nginxRateLimitRps: number;
  nginxBurst: number;
  maxBodySizeMb: number;
  adminAllowedIps: string; // comma-separated
  clientAllowedIps: string; // optional comma-separated
  enableBasicAuth: boolean;
  logLevel: 'ERROR' | 'WARNING' | 'INFO';
  storePromptsInDb: boolean;
  turnOffMessageLogging: boolean;
  postgresVersion: string;
  litellmImageTag: string;
  timezone: string;
  deployPath: string;
}

export interface SecurityCheckItem {
  id: string;
  category: 'Сеть' | 'Секреты' | 'Доступ' | 'Надёжность';
  title: string;
  detail: string;
  critical: boolean;
}

export interface GatewayState {
  server: ServerSettings;
  providers: ProviderConfig[];
  projects: ProjectAlias[];
  checkedSecurityIds: string[];
}

export interface GeneratedFile {
  path: string;
  language: 'yaml' | 'nginx' | 'bash' | 'env' | 'markdown' | 'text';
  summary: string;
  content: string;
}
