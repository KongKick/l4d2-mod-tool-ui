import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import {
  addAgentModelProviderModel,
  createAgentModelProvider,
  deleteAgentModelProvider,
  deleteAgentModelProviderModel,
  listAgentModelProviders,
  updateAgentModelProvider,
  type AgentModelProvider,
} from "../api";
import { GlassButton } from "./GlassButton";
import { Icon } from "./Icon";
import { ConfirmDialog, EmptyState, Panel, PanelHeader } from "./ui";

interface Props {
  onNotify: (msg: string) => void;
  /** 是否为当前激活页面；首次激活时才拉取模型供应商列表 */
  active: boolean;
}

interface ProviderFormState {
  name: string;
  baseUrl: string;
  completionsPath: string;
  embeddingsPath: string;
}

const DEFAULT_COMPLETIONS_PATH = "v1/chat/completions";
const DEFAULT_EMBEDDINGS_PATH = "v1/embeddings";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function emptyForm(): ProviderFormState {
  return {
    name: "",
    baseUrl: "",
    completionsPath: DEFAULT_COMPLETIONS_PATH,
    embeddingsPath: DEFAULT_EMBEDDINGS_PATH,
  };
}

function formFromProvider(provider: AgentModelProvider): ProviderFormState {
  return {
    name: provider.name ?? "",
    baseUrl: provider.baseUrl ?? "",
    completionsPath: provider.completionsPath || DEFAULT_COMPLETIONS_PATH,
    embeddingsPath: provider.embeddingsPath || DEFAULT_EMBEDDINGS_PATH,
  };
}

function Field({
  label,
  hint,
  className,
  children,
}: {
  label: string;
  hint?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <label className={className ? `block ${className}` : "block"}>
      <span className="mb-1 block text-[11.5px] font-medium text-dim">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[10.5px] leading-relaxed text-faint">{hint}</span>}
    </label>
  );
}

/**
 * 模型供应商页：集中管理「URL + API Key 主表」与「模型 ID 子表」。
 *
 * <p>密钥只写不读：接口只返回 apiKeySet；修改时留空保持旧密钥，输入新值覆盖，也可显式清除。
 * 删除主表或模型前由后端检查智能体引用，被引用时拒绝并列出智能体名称。
 */
export function ModelConfigPanel({ onNotify, active }: Props) {
  const [providers, setProviders] = useState<AgentModelProvider[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [form, setForm] = useState<ProviderFormState>(emptyForm);
  const [apiKey, setApiKey] = useState("");
  const [clearApiKey, setClearApiKey] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [modelInput, setModelInput] = useState("");
  const [addingModel, setAddingModel] = useState(false);
  const [deletingModel, setDeletingModel] = useState<string | null>(null);
  /** 新建态暂存的模型 ID，点击创建时随主表一起提交 */
  const [pendingModels, setPendingModels] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);
  const [reapplyWarnings, setReapplyWarnings] = useState<string[]>([]);
  const [confirmDeleteProvider, setConfirmDeleteProvider] = useState<AgentModelProvider | null>(null);
  const [modelToDelete, setModelToDelete] = useState<string | null>(null);
  const [discardConfirm, setDiscardConfirm] = useState<{
    message: string;
    action: () => void;
  } | null>(null);

  const mountedRef = useRef(true);
  const loadedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!active || loadedRef.current) return;
    loadedRef.current = true;
    void refreshProviders();
    // 仅首次激活时自动加载；后续通过刷新按钮或写操作更新
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  function applyProviderForm(provider: AgentModelProvider | null) {
    setForm(provider ? formFromProvider(provider) : emptyForm());
    setApiKey("");
    setClearApiKey(false);
    setShowKey(false);
    setDirty(false);
    setError(null);
    setModelInput("");
    setModelError(null);
    setPendingModels([]);
    setModelToDelete(null);
    setReapplyWarnings([]);
  }

  async function refreshProviders() {
    if (saving || deleting || addingModel || deletingModel) return;
    setLoading(true);
    setLoadError(null);
    try {
      const list = await listAgentModelProviders();
      if (!mountedRef.current) return;
      setProviders(list);
      const target =
        (selectedId !== null ? list.find((item) => item.id === selectedId) : null) ??
        (isNew ? null : list[0] ?? null);
      if (target) {
        setIsNew(false);
        setSelectedId(target.id);
        applyProviderForm(target);
      } else if (list.length > 0) {
        const first = list[0];
        setIsNew(false);
        setSelectedId(first.id);
        applyProviderForm(first);
      } else {
        setIsNew(false);
        setSelectedId(null);
        applyProviderForm(null);
      }
    } catch (e) {
      if (mountedRef.current) {
        loadedRef.current = false;
        setLoadError("读取模型供应商失败：" + errorText(e));
      }
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }

  const selectedProvider = selectedId === null
    ? null
    : providers.find((item) => item.id === selectedId) ?? null;
  const editingExisting = !isNew && selectedProvider !== null;
  const busyWrite = saving || deleting || addingModel || deletingModel !== null;

  function runAfterDiscard(message: string, action: () => void) {
    if (!dirty) {
      action();
      return;
    }
    setDiscardConfirm({ message, action });
  }

  function selectProvider(id: number) {
    if (busyWrite) return;
    if (!isNew && selectedId === id) return;
    const target = providers.find((item) => item.id === id);
    if (!target) return;
    runAfterDiscard("当前模型供应商有尚未保存的修改，切换后这些修改会丢失。", () => {
      setIsNew(false);
      setSelectedId(target.id);
      applyProviderForm(target);
    });
  }

  function startNewProvider() {
    if (busyWrite) return;
    runAfterDiscard("当前模型供应商有尚未保存的修改，新建后这些修改会丢失。", () => {
      setIsNew(true);
      setSelectedId(null);
      applyProviderForm(null);
    });
  }

  function handleRefresh() {
    if (busyWrite || loading) return;
    if (dirty) {
      setDiscardConfirm({
        message: "刷新会重新读取已保存的模型供应商，并放弃当前未保存的修改。",
        action: () => void refreshProviders(),
      });
      return;
    }
    void refreshProviders();
  }

  function updateForm(patch: Partial<ProviderFormState>) {
    setForm((prev) => ({ ...prev, ...patch }));
    setDirty(true);
    setError(null);
    setReapplyWarnings([]);
  }

  async function handleSaveProvider() {
    if (busyWrite) return;
    const creating = isNew;
    const name = form.name.trim();
    const baseUrl = form.baseUrl.trim();
    if (!name) {
      setError("供应商名称不能为空");
      return;
    }
    if (!baseUrl) {
      setError("Base URL 不能为空");
      return;
    }
    if (!/^https?:\/\//i.test(baseUrl)) {
      setError("Base URL 必须以 http:// 或 https:// 开头");
      return;
    }
    if (!creating && selectedId === null) return;

    setSaving(true);
    setError(null);
    setModelError(null);
    try {
      let saved: AgentModelProvider;
      if (creating) {
        saved = await createAgentModelProvider({
          name,
          baseUrl,
          apiKey: apiKey.trim() ? apiKey.trim() : null,
          completionsPath: form.completionsPath.trim() || null,
          embeddingsPath: form.embeddingsPath.trim() || null,
          models: pendingModels,
        });
        if (!mountedRef.current) return;
        setProviders((prev) => [...prev, saved]);
      } else {
        saved = await updateAgentModelProvider(selectedId as number, {
          name,
          baseUrl,
          apiKey: apiKey.trim() ? apiKey.trim() : null,
          clearApiKey,
          completionsPath: form.completionsPath.trim() || null,
          embeddingsPath: form.embeddingsPath.trim() || null,
        });
        if (!mountedRef.current) return;
        setProviders((prev) => prev.map((item) => (item.id === saved.id ? saved : item)));
      }
      setIsNew(false);
      setSelectedId(saved.id);
      applyProviderForm(saved);
      const warnings = saved.warnings ?? [];
      setReapplyWarnings(warnings);
      if (warnings.length > 0) {
        onNotify(`模型供应商已保存，但有 ${warnings.length} 个引用智能体重新应用失败`);
      } else {
        onNotify(creating ? `已创建模型供应商「${saved.name}」` : `模型供应商「${saved.name}」已保存`);
      }
    } catch (e) {
      if (!mountedRef.current) return;
      const message = errorText(e);
      setError(message);
      onNotify("保存模型供应商失败：" + message);
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }

  async function handleDeleteProvider() {
    const target = confirmDeleteProvider;
    if (!target || deleting) return;
    setDeleting(true);
    setError(null);
    try {
      await deleteAgentModelProvider(target.id);
      if (!mountedRef.current) return;
      const remaining = providers.filter((item) => item.id !== target.id);
      setProviders(remaining);
      setConfirmDeleteProvider(null);
      onNotify(`已删除模型供应商「${target.name}」`);
      if (selectedId === target.id) {
        if (remaining.length > 0) {
          const index = Math.max(0, providers.findIndex((item) => item.id === target.id));
          const next = remaining[Math.min(index, remaining.length - 1)] ?? remaining[0];
          setIsNew(false);
          setSelectedId(next.id);
          applyProviderForm(next);
        } else {
          setIsNew(false);
          setSelectedId(null);
          applyProviderForm(null);
        }
      }
    } catch (e) {
      if (!mountedRef.current) return;
      const message = errorText(e);
      setError(message);
      setConfirmDeleteProvider(null);
      onNotify("删除模型供应商失败：" + message);
    } finally {
      if (mountedRef.current) setDeleting(false);
    }
  }

  async function handleAddModel() {
    if (addingModel || saving || deleting || deletingModel !== null) return;
    const modelName = modelInput.trim();
    if (!modelName) {
      setModelError("请输入模型 ID");
      return;
    }
    if (isNew) {
      // 新建态只暂存在本地，创建主表时随请求一起入库
      if (modelName.length > 200) {
        setModelError("模型 ID 不能超过 200 个字符");
        return;
      }
      if (pendingModels.includes(modelName)) {
        setModelError(`模型 ID 已存在：${modelName}`);
        return;
      }
      setPendingModels((prev) => [...prev, modelName]);
      setModelInput("");
      setModelError(null);
      setDirty(true);
      return;
    }
    if (selectedId === null) return;
    setAddingModel(true);
    setError(null);
    setModelError(null);
    try {
      const updated = await addAgentModelProviderModel(selectedId, modelName);
      if (!mountedRef.current) return;
      setProviders((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      setModelInput("");
      onNotify(`已添加模型 ID「${modelName}」`);
    } catch (e) {
      if (!mountedRef.current) return;
      setModelError(errorText(e));
    } finally {
      if (mountedRef.current) setAddingModel(false);
    }
  }

  function handleRemovePendingModel(model: string) {
    if (saving) return;
    setPendingModels((prev) => prev.filter((item) => item !== model));
    setModelError(null);
    setError(null);
    setDirty(true);
  }

  async function handleDeleteModel() {
    const target = modelToDelete;
    if (target === null || selectedId === null || deletingModel !== null) return;
    setDeletingModel(target);
    setError(null);
    setModelError(null);
    try {
      const updated = await deleteAgentModelProviderModel(selectedId, target);
      if (!mountedRef.current) return;
      setProviders((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      setModelToDelete(null);
      onNotify(`已删除模型 ID「${target}」`);
    } catch (e) {
      if (!mountedRef.current) return;
      setModelError(errorText(e));
      setModelToDelete(null);
    } finally {
      if (mountedRef.current) setDeletingModel(null);
    }
  }

  const showEditor = isNew || editingExisting;
  const displayedModels = isNew ? pendingModels : selectedProvider?.models ?? [];

  return (
    <Panel className="h-full">
      <PanelHeader
        title="模型供应商"
        meta={`${providers.length} 个供应商`}
        hint="集中管理模型供应商的 Base URL、API Key 与接口路径，智能体可快速切换模型"
        actions={
          <GlassButton
            size="sm"
            variant="ghost"
            onClick={handleRefresh}
            disabled={loading || busyWrite}
            title="重新读取模型供应商列表"
          >
            <Icon name="refresh" size={13} className={loading ? "animate-spin" : undefined} />
            {loading ? "刷新中…" : "刷新"}
          </GlassButton>
        }
      />

      <div className="flex min-h-0 flex-1">
        <aside className="flex w-[232px] shrink-0 flex-col border-r border-line bg-[var(--card-bg-soft)] 2xl:w-[264px]">
          <div className="shrink-0 px-2.5 py-2.5">
            <GlassButton
              size="xs"
              variant="glass"
              className="w-full"
              onClick={startNewProvider}
              disabled={busyWrite}
              title="新建一组 Base URL + API Key 模型供应商"
            >
              <Icon name="plus" size={12} />
              新建模型供应商
            </GlassButton>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2.5">
            {loading && providers.length === 0 ? (
              <p className="px-1.5 py-2 text-[11.5px] text-faint">正在读取模型供应商…</p>
            ) : providers.length === 0 ? (
              <p className="px-1.5 py-2 text-[11.5px] leading-relaxed text-faint">
                还没有模型供应商，点击上方「新建模型供应商」开始。
              </p>
            ) : (
              <div className="flex flex-col gap-1">
                {providers.map((item) => {
                  const activeItem = !isNew && item.id === selectedId;
                  const modelCount = item.models?.length ?? 0;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => selectProvider(item.id)}
                      className={`w-full rounded-[9px] border px-2.5 py-2 text-left transition-colors ${
                        activeItem
                          ? "border-[color-mix(in_srgb,var(--accent)_45%,transparent)] bg-[var(--accent-soft)]"
                          : "border-transparent hover:border-line hover:bg-[var(--card-bg)]"
                      }`}
                    >
                      <div className="flex items-center gap-1.5">
                        <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-ink">
                          {item.name}
                        </span>
                        <span className="shrink-0 font-mono text-[10px] text-faint">{modelCount} 个模型</span>
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5">
                        <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-faint">
                          {item.baseUrl}
                        </span>
                        <span
                          className={`shrink-0 text-[10px] ${
                            item.apiKeySet ? "text-[var(--accent)]" : "text-faint"
                          }`}
                        >
                          {item.apiKeySet ? "Key 已配置" : "未配置 Key"}
                        </span>
                      </div>
                    </button>
                  );
                })}
                {isNew && (
                  <div
                    role="status"
                    aria-current="true"
                    className="w-full rounded-[9px] border border-[color-mix(in_srgb,var(--accent)_45%,transparent)] bg-[var(--accent-soft)] px-2.5 py-2 text-left"
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-ink">
                        {form.name.trim() || "新建模型供应商"}
                      </span>
                      <span className="shrink-0 text-[10px] text-[var(--accent)]">
                        {pendingModels.length > 0 ? `待保存 ${pendingModels.length} 个模型` : "新建中"}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[10px] text-faint">
                      {form.baseUrl.trim() || "尚未填写 Base URL"}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </aside>

        <main className="min-w-0 flex-1 overflow-y-auto px-5 py-4">
          {error && (
            <div className="mb-3 w-full rounded-[10px] border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--danger)_8%,transparent)] px-3 py-2 text-[11.5px] leading-relaxed break-words whitespace-pre-wrap text-[var(--danger)]">
              {error}
            </div>
          )}
          {reapplyWarnings.length > 0 && (
            <div className="mb-3 w-full rounded-[10px] border border-[color-mix(in_srgb,var(--accent)_35%,transparent)] bg-[var(--accent-soft)] px-3 py-2 text-[11.5px] leading-relaxed text-dim">
              <div className="font-medium text-ink">
                模型供应商已保存，但以下引用智能体重新应用失败（旧运行实例仍保留）：
              </div>
              <ul className="mt-1 space-y-1">
                {reapplyWarnings.map((item) => (
                  <li key={item} className="break-words whitespace-pre-wrap">
                    · {item}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {loadError && providers.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
              <p className="text-[12px] text-[var(--danger)]">{loadError}</p>
              <GlassButton
                size="sm"
                variant="glass"
                onClick={() => {
                  loadedRef.current = true;
                  void refreshProviders();
                }}
              >
                <Icon name="refresh" size={12} />
                重试
              </GlassButton>
            </div>
          ) : loading && providers.length === 0 ? (
            <div className="flex h-full items-center justify-center text-[12px] text-faint">
              正在读取模型供应商…
            </div>
          ) : !showEditor ? (
            <EmptyState
              icon="database"
              title="还没有模型供应商"
              desc="新建一组 Base URL + API Key 模型供应商，再添加模型 ID；智能体在「模型接入」中就能直接选择并快速切换模型。"
              action={
                <GlassButton size="sm" variant="primary" onClick={startNewProvider}>
                  <Icon name="plus" size={13} />
                  新建模型供应商
                </GlassButton>
              }
            />
          ) : (
            <div className="flex w-full max-w-[780px] flex-col gap-4 2xl:max-w-[960px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="truncate text-[14px] font-semibold text-ink">
                    {isNew ? "新建模型供应商" : selectedProvider?.name || "模型供应商"}
                  </h3>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-faint">
                    {isNew
                      ? "填写供应商信息、API Key 与模型 ID，点击「创建供应商」后一起保存入库"
                      : "修改 URL、Key 或路径后保存，引用它的已启用智能体会自动尝试重新应用"}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {editingExisting && selectedProvider && (
                    <GlassButton
                      size="sm"
                      variant="danger"
                      onClick={() => {
                        setError(null);
                        setConfirmDeleteProvider(selectedProvider);
                      }}
                      disabled={busyWrite}
                      title="删除该模型供应商及其全部模型 ID"
                    >
                      <Icon name="trash" size={13} />
                      删除供应商
                    </GlassButton>
                  )}
                  <GlassButton
                    size="sm"
                    variant="primary"
                    onClick={() => void handleSaveProvider()}
                    disabled={busyWrite || (!isNew && !dirty)}
                    title={isNew ? "创建模型供应商并一并保存模型 ID" : "保存模型供应商信息"}
                  >
                    {saving ? "保存中…" : isNew ? "创建供应商" : "保存修改"}
                  </GlassButton>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <Field label="供应商名称" hint="用于在智能体「模型接入」下拉中区分不同供应商">
                  <input
                    className="field"
                    value={form.name}
                    placeholder="例如 DeepSeek 官方"
                    onChange={(e) => updateForm({ name: e.currentTarget.value })}
                  />
                </Field>
                <Field label="模型接口 Base URL" hint="OpenAI 兼容接口地址，必须 http:// 或 https:// 开头">
                  <input
                    className="field font-mono"
                    value={form.baseUrl}
                    placeholder="https://api.deepseek.com/v1"
                    onChange={(e) => updateForm({ baseUrl: e.currentTarget.value })}
                  />
                </Field>
                <Field
                  label="API Key"
                  className="sm:col-span-2"
                  hint={
                    clearApiKey
                      ? "保存后将清除模型供应商密钥；引用它的已启用智能体重新应用时会因缺少 Key 失败并保留旧运行实例"
                      : selectedProvider?.apiKeySet || apiKey
                        ? "密钥不会回显；留空表示沿用已保存的密钥"
                        : "可选；智能体启用时如果所选模型供应商没有 Key 会校验失败，本地免鉴权服务可留空"
                  }
                >
                  <div className="flex items-center gap-1.5">
                    <div className="relative min-w-0 flex-1">
                      <input
                        className="field pr-9 font-mono"
                        type={showKey ? "text" : "password"}
                        autoComplete="new-password"
                        value={apiKey}
                        placeholder={
                          clearApiKey
                            ? "保存后将清除密钥"
                            : selectedProvider?.apiKeySet
                              ? isNew
                                ? "请输入 API Key"
                                : "已配置（留空不修改）"
                              : "请输入 API Key"
                        }
                        onChange={(e) => {
                          setApiKey(e.currentTarget.value);
                          if (e.currentTarget.value) setClearApiKey(false);
                          setDirty(true);
                          setError(null);
                          setReapplyWarnings([]);
                        }}
                      />
                      <button
                        type="button"
                        className="absolute top-1/2 right-2 -translate-y-1/2 text-faint hover:text-ink disabled:opacity-40"
                        onClick={() => setShowKey((value) => !value)}
                        title={showKey ? "隐藏密钥" : "显示密钥"}
                        aria-label={showKey ? "隐藏密钥" : "显示密钥"}
                      >
                        <Icon name={showKey ? "eyeOff" : "eye"} size={14} />
                      </button>
                    </div>
                    {(selectedProvider?.apiKeySet || apiKey) && (
                      <GlassButton
                        size="xs"
                        variant={clearApiKey ? "glass" : "ghost"}
                        onClick={() => {
                          setClearApiKey((value) => !value);
                          setApiKey("");
                          setDirty(true);
                          setError(null);
                          setReapplyWarnings([]);
                        }}
                        title="清除已保存的 API Key"
                      >
                        {clearApiKey ? "取消清除" : "清除"}
                      </GlassButton>
                    )}
                  </div>
                </Field>
                <Field label="Completions 路径" hint="留空时使用默认 v1/chat/completions">
                  <input
                    className="field font-mono"
                    value={form.completionsPath}
                    placeholder="v1/chat/completions"
                    onChange={(e) => updateForm({ completionsPath: e.currentTarget.value })}
                  />
                </Field>
                <Field label="Embeddings 路径" hint="留空时使用默认 v1/embeddings">
                  <input
                    className="field font-mono"
                    value={form.embeddingsPath}
                    placeholder="v1/embeddings"
                    onChange={(e) => updateForm({ embeddingsPath: e.currentTarget.value })}
                  />
                </Field>
              </div>

              <section className="rounded-[12px] border border-line bg-[var(--card-bg-soft)] p-3.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h4 className="text-[12.5px] font-semibold text-ink">
                      模型 ID 列表
                      {(isNew || editingExisting) && (
                        <span className="ml-1.5 font-mono text-[10.5px] font-normal text-faint">
                          {displayedModels.length} 个
                          {isNew && displayedModels.length > 0 ? "（待保存）" : ""}
                        </span>
                      )}
                    </h4>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-faint">
                      {isNew
                        ? "模型 ID 会原样作为请求中的 model 字段；创建模型供应商时一起保存，同一模型供应商下不可重复。"
                        : "模型 ID 会原样作为请求中的 model 字段；同一模型供应商下不可重复，正在被智能体使用的模型无法删除。"}
                    </p>
                  </div>
                </div>

                {displayedModels.length > 0 ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {displayedModels.map((model) => (
                      <span
                        key={model}
                        className="inline-flex max-w-full items-center gap-1.5 rounded-[9px] border border-line bg-[var(--card-bg)] py-1 pr-1 pl-2.5 text-[11.5px] font-mono text-ink shadow-[inset_0_1px_0_var(--glass-hi)]"
                      >
                        <Icon name="box" size={11} className="shrink-0 text-faint" />
                        <span className="max-w-[420px] truncate">{model}</span>
                        <button
                          type="button"
                          className="grid h-[18px] w-[18px] shrink-0 place-items-center rounded-[6px] text-faint transition-colors hover:bg-[color-mix(in_srgb,var(--danger)_12%,transparent)] hover:text-[var(--danger)] disabled:opacity-40"
                          disabled={busyWrite}
                          onClick={() => {
                            if (isNew) {
                              handleRemovePendingModel(model);
                              return;
                            }
                            setError(null);
                            setModelError(null);
                            setModelToDelete(model);
                          }}
                          aria-label={isNew ? `移除模型 ${model}` : `删除模型 ${model}`}
                          title={isNew ? `从待保存列表移除 ${model}` : `删除模型 ${model}`}
                        >
                          <Icon name="close" size={10} />
                        </button>
                      </span>
                    ))}
                  </div>
                ) : (
                  <p className="mt-3 rounded-[9px] border border-dashed border-line px-3 py-2.5 text-[11.5px] text-faint">
                    {isNew
                      ? "还没有模型 ID，可在下方输入；点击「创建供应商」时会随模型供应商一起保存。"
                      : "还没有模型 ID，在下方输入模型名称添加。"}
                  </p>
                )}

                <form
                  className="mt-3 flex flex-wrap items-start gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleAddModel();
                  }}
                >
                  <label className="min-w-[220px] flex-1">
                    <span className="sr-only">模型 ID</span>
                    <input
                      className="field font-mono"
                      value={modelInput}
                      placeholder="输入模型 ID，例如 deepseek-chat"
                      disabled={addingModel || busyWrite}
                      onChange={(e) => {
                        setModelInput(e.currentTarget.value);
                        setModelError(null);
                      }}
                    />
                  </label>
                  <GlassButton
                    size="sm"
                    variant="glass"
                    type="submit"
                    disabled={addingModel || busyWrite || !modelInput.trim()}
                    title={isNew ? "添加到待保存列表，创建时一起入库" : "添加模型 ID"}
                  >
                    <Icon name="plus" size={12} />
                    {addingModel ? "添加中…" : "添加模型"}
                  </GlassButton>
                </form>
                {modelError && (
                  <p className="mt-2 text-[11.5px] leading-relaxed break-words text-[var(--danger)]">
                    {modelError}
                  </p>
                )}
              </section>
            </div>
          )}
        </main>
      </div>

      {confirmDeleteProvider && (
        <ConfirmDialog
          title="删除模型供应商"
          message={
            <span>
              确定删除模型供应商
              <span className="font-medium text-ink">「{confirmDeleteProvider.name}」</span>
              及其下的 {confirmDeleteProvider.models?.length ?? 0} 个模型 ID 吗？
            </span>
          }
          details={[
            "正在被智能体引用的模型供应商无法删除，后端会列出占用它的智能体",
            "删除后不可恢复，需要重新填写 Base URL 与 API Key",
          ]}
          confirmText="删除供应商"
          busy={deleting}
          onCancel={() => {
            if (!deleting) setConfirmDeleteProvider(null);
          }}
          onConfirm={() => void handleDeleteProvider()}
        />
      )}

      {modelToDelete !== null && selectedProvider && (
        <ConfirmDialog
          title="删除模型 ID"
          message={
            <span>
              确定从
              <span className="font-medium text-ink">「{selectedProvider.name}」</span>
              删除模型
              <span className="font-mono text-ink">{modelToDelete}</span>
              吗？
            </span>
          }
          details={["正在被智能体使用的模型无法删除", "删除后可在模型列表重新添加"]}
          confirmText="删除模型"
          busy={deletingModel !== null}
          onCancel={() => {
            if (deletingModel === null) setModelToDelete(null);
          }}
          onConfirm={() => void handleDeleteModel()}
        />
      )}

      {discardConfirm && (
        <ConfirmDialog
          title="放弃未保存的修改？"
          tone="primary"
          icon="info"
          message={discardConfirm.message}
          confirmText="放弃修改"
          cancelText="继续编辑"
          onCancel={() => setDiscardConfirm(null)}
          onConfirm={() => {
            const action = discardConfirm.action;
            setDiscardConfirm(null);
            action();
          }}
        />
      )}
    </Panel>
  );
}