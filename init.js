// Archive Kit (GUI plugin, contract 1.22):
// - "归档" item in the sidebar session right-click menu (menu: session.row)
// - an "归档会话" panel listing archived sessions of the local server (restore / delete)
// - a settings page for auto-deleting archived sessions after N days (default off, 30 days, local server only)

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

const LOCAL = "local";
const DAY_MS = 24 * 60 * 60 * 1000;
const SWEEP_INTERVAL_SECONDS = 60 * 60;
const SWEEP_STARTUP_DELAY_SECONDS = 15;
const SWEEP_CLAIM_MS = 50 * 60 * 1000;
const PAGE_LIMIT = "100";
const DAY_OPTIONS = [
    { value: "7", label: "7 天" },
    { value: "14", label: "14 天" },
    { value: "30", label: "30 天" },
    { value: "60", label: "60 天" },
    { value: "90", label: "90 天" },
];

function errText(err) {
    return String(err && err.message ? err.message : err);
}

function resText(res) {
    if (!res) return "无响应";
    return res.error || (res.status ? "HTTP " + res.status : "请求失败");
}

function pad2(n) {
    return n < 10 ? "0" + n : String(n);
}

function formatTime(ms) {
    if (!ms) return "";
    const d = new Date(ms);
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes());
}

module.exports = plugin.defineWindow((ctx) => {
    const Server = ctx.GetService("Server");
    const Store = ctx.GetService("Store");
    const Toast = ctx.GetService("Toast");
    const Sessions = ctx.GetService("Sessions");
    const Layout = ctx.GetService("Layout");
    const Tabs = ctx.GetService("Tabs");
    const Dialog = ctx.GetService("Dialog");

    const enabledStore = Store.Value("autoDeleteEnabled", false);
    const daysStore = Store.Value("autoDeleteDays", 30);
    const lastSweepStore = Store.Value("lastSweepAt", 0);

    const changed = ctx.CreateSignal();

    // ---- state ----
    let archived = []; // Session.Info[] of the local server
    let loaded = false;
    let loading = false;
    let loadError = "";
    let preview = null; // { count, total, days, at, error }
    let previewLoading = false;
    let sweeping = false;
    let lastSweepResult = "";

    // ---- server helpers (local server only) ----
    async function fetchArchived() {
        const all = [];
        let cursor = null;
        let guard = 0;
        do {
            let path = "/api/session?parentID=null&archived=true&order=desc&limit=" + PAGE_LIMIT;
            if (cursor) path += "&cursor=" + Server.EncodeUri(cursor);
            const res = await Server.RequestAsync("GET", path, undefined, { server: LOCAL });
            if (!res.ok) throw new Error(resText(res));
            const data = res.json && Array.isArray(res.json.data) ? res.json.data : [];
            for (const s of data) all.push(s);
            cursor = res.json && res.json.cursor ? res.json.cursor.next : null;
            guard += 1;
        } while (cursor && guard < 50);
        return all;
    }

    async function refreshArchived(showToast) {
        if (loading) return;
        loading = true;
        loadError = "";
        changed.Fire();
        try {
            archived = await fetchArchived();
            loaded = true;
            if (showToast) Toast.Success("归档会话已刷新", "共 " + archived.length + " 个");
        } catch (err) {
            loadError = errText(err);
        } finally {
            loading = false;
            changed.Fire();
        }
    }

    async function setArchived(sessionId, value) {
        const session = Sessions.Get(sessionId);
        const server = session && session.serverId ? session.serverId : undefined;
        const opts = server ? { server: server } : undefined;
        const res = await Server.RequestAsync("PATCH", "/api/session/" + Server.EncodeUri(sessionId), { archived: value }, opts);
        if (!res.ok) throw new Error(resText(res));
    }

    async function deleteArchived(sessionId) {
        const res = await Server.RequestAsync("DELETE", "/api/session/" + Server.EncodeUri(sessionId), undefined, { server: LOCAL });
        if (!res.ok) throw new Error(resText(res));
    }

    // ---- actions ----
    function archiveFromMenu(sessionId) {
        task.spawn(async () => {
            try {
                await setArchived(sessionId, true);
                Toast.Success("已归档会话");
                if (loaded) refreshArchived(false);
            } catch (err) {
                Toast.Error("归档失败", errText(err));
            }
        });
    }

    function restoreSession(sessionId, openAfter) {
        task.spawn(async () => {
            try {
                await setArchived(sessionId, false);
                Toast.Success("已恢复会话");
                if (openAfter) {
                    Tabs.Open({ server: LOCAL, sessionId: sessionId });
                }
                if (loaded) refreshArchived(false);
            } catch (err) {
                Toast.Error("恢复失败", errText(err));
            }
        });
    }

    function confirmDeleteSession(sessionId, title) {
        task.spawn(async () => {
            const ok = await Dialog.ConfirmAsync({
                title: "永久删除归档会话",
                body: "将永久删除「" + (title || sessionId) + "」及其子会话，无法恢复。",
                confirmLabel: "删除",
                cancelLabel: "取消",
                destructive: true,
            });
            if (!ok) return;
            try {
                await deleteArchived(sessionId);
                Toast.Success("已删除归档会话");
                if (loaded) refreshArchived(false);
            } catch (err) {
                Toast.Error("删除失败", errText(err));
            }
        });
    }

    // ---- auto-delete ----
    function dueSessions(list, days, nowMs) {
        const cutoff = nowMs - days * DAY_MS;
        const openIds = new Set();
        const routed = Sessions.Routed();
        if (routed) openIds.add(routed.id);
        for (const s of Sessions.Open()) openIds.add(s.id);
        return list.filter((s) => {
            const at = s.time && typeof s.time.archived === "number" ? s.time.archived : 0;
            if (!at || at > cutoff) return false;
            if (openIds.has(s.id)) return false;
            const known = Sessions.Get(s.id);
            if (known && known.busy) return false;
            return true;
        });
    }

    async function computePreview() {
        if (previewLoading) return;
        previewLoading = true;
        changed.Fire();
        try {
            const days = Number(daysStore.Get()) || 30;
            const list = await fetchArchived();
            const due = dueSessions(list, days, Date.now());
            preview = { count: due.length, total: list.length, days: days, at: Date.now(), error: "" };
        } catch (err) {
            preview = { count: 0, total: 0, days: Number(daysStore.Get()) || 30, at: Date.now(), error: errText(err) };
        } finally {
            previewLoading = false;
            changed.Fire();
        }
    }

    async function runSweep(manual) {
        if (sweeping) return;
        if (!manual) {
            if (!enabledStore.Get()) return;
            const last = Number(lastSweepStore.Get()) || 0;
            if (Date.now() - last < SWEEP_CLAIM_MS) return;
        }
        sweeping = true;
        lastSweepStore.Set(Date.now());
        changed.Fire();
        let deleted = 0;
        let failed = 0;
        try {
            const days = Number(daysStore.Get()) || 30;
            const list = await fetchArchived();
            const due = dueSessions(list, days, Date.now());
            for (const s of due) {
                try {
                    await deleteArchived(s.id);
                    deleted += 1;
                    console.log("archive-kit: deleted archived session", s.id, s.title || "");
                } catch (err) {
                    failed += 1;
                    console.error("archive-kit: delete failed", s.id, errText(err));
                }
            }
            lastSweepResult = "删除 " + deleted + " 个" + (failed ? "，失败 " + failed + " 个" : "");
            if (manual || deleted > 0 || failed > 0) {
                if (failed > 0) Toast.Error("归档清理完成（部分失败）", lastSweepResult);
                else Toast.Success("归档清理完成", lastSweepResult);
            }
            if (loaded) refreshArchived(false);
            if (preview) computePreview();
        } catch (err) {
            lastSweepResult = "失败：" + errText(err);
            Toast.Error("归档清理失败", errText(err));
            console.error("archive-kit: sweep failed", err);
        } finally {
            sweeping = false;
            changed.Fire();
        }
    }

    // Hourly loop, plus once shortly after startup.
    task.spawn(async () => {
        await task.wait(SWEEP_STARTUP_DELAY_SECONDS);
        await runSweep(false);
        while (true) {
            await task.wait(SWEEP_INTERVAL_SECONDS);
            await runSweep(false);
        }
    });

    // ---- right-click menu on sidebar sessions ----
    ctx.AddMenuItem({
        menu: "session.row",
        id: "archive",
        title: "归档",
        order: 50,
        when(sessionId) {
            return Boolean(sessionId);
        },
        run(sessionId) {
            if (sessionId) archiveFromMenu(sessionId);
        },
    });

    // ---- command: open the archived sessions panel ----
    ctx.AddCommand({
        id: "open-panel",
        title: "归档会话",
        description: "打开归档会话面板",
        group: "会话",
        requiresSession: true,
        run() {
            Layout.OpenPanel("archived");
        },
    });

    // ---- panel: archived sessions ----
    ctx.AddPanel({
        id: "archived",
        title: "归档会话",
        description: "查看、恢复或删除已归档会话",
        icon: "archive",
        launcher: true,
        onFocus() {
            refreshArchived(false);
        },
        render(view) {
            const version = [
                changed.Version(),
                loading,
                loadError,
                archived.length,
                archived.length ? archived[0].id : "",
                archived.length ? archived[archived.length - 1].id : "",
            ].join("|");
            return view.Memo("archive-kit-panel", version, () => {
                if (!loaded && !loading && !loadError) {
                    task.spawn(() => refreshArchived(false));
                }
                const header = ui.row({ w: "full", align: "center", gap: 8 }, [
                    ui.text("归档会话", { weight: "semibold", size: 15 }),
                    ui.text(loaded ? String(archived.length) + " 个" : "", { color: "text-weak", size: 12 }),
                    ui.spacer({ grow: 1 }),
                    ui.button({
                        text: loading ? "刷新中…" : "刷新",
                        size: "small",
                        variant: "outline",
                        disabled: loading,
                        onPress: view.Handler(() => refreshArchived(true)),
                    }),
                ]);
                if (loadError) {
                    return ui.col({ w: "full", h: "full", gap: 8, pad: 12 }, [
                        header,
                        ui.text("加载失败：" + loadError, { color: "status-danger" }),
                        ui.button({
                            text: "重试",
                            size: "small",
                            variant: "outline",
                            onPress: view.Handler(() => refreshArchived(false)),
                        }),
                    ]);
                }
                if (!loaded) {
                    return ui.col({ w: "full", h: "full", gap: 8, pad: 12 }, [
                        header,
                        ui.text("正在加载…", { color: "text-weak" }),
                    ]);
                }
                if (archived.length === 0) {
                    return ui.col({ w: "full", h: "full", gap: 8, pad: 12 }, [
                        header,
                        ui.text("没有归档会话。可在侧边栏会话上右键 → 归档。", { color: "text-weak" }),
                    ]);
                }
                const rows = archived.map((s) =>
                    ui.row(
                        { key: "arch-" + s.id, w: "full", align: "center", gap: 8, pad: 8, fill: "surface-1", radius: 6 },
                        [
                            ui.col({ grow: 1, minW: 0, gap: 2 }, [
                                ui.text(s.title || s.id, { weight: "semibold", truncate: true }),
                                ui.text("归档于 " + formatTime(s.time && s.time.archived), { size: 11, color: "text-weak" }),
                            ]),
                            ui.button({
                                text: "恢复",
                                size: "small",
                                variant: "outline",
                                onPress: view.Handler(() => restoreSession(s.id, true)),
                            }),
                            ui.button({
                                text: "删除",
                                size: "small",
                                variant: "danger",
                                onPress: view.Handler(() => confirmDeleteSession(s.id, s.title)),
                            }),
                        ]
                    )
                );
                return ui.col({ w: "full", h: "full", gap: 8, pad: 12 }, [
                    header,
                    ui.col({ w: "full", gap: 6, scrollY: true, grow: 1 }, rows),
                ]);
            });
        },
    });

    // ---- settings page: auto-delete ----
    ctx.AddSettingsPage({
        id: "auto-delete",
        title: "归档清理",
        description: "归档超过指定天数后自动删除（仅本机服务端，默认关闭）",
        render(view) {
            const enabled = enabledStore.Get();
            const days = String(Number(daysStore.Get()) || 30);
            const version = [
                changed.Version(),
                enabled,
                days,
                previewLoading,
                preview ? preview.at : 0,
                sweeping,
                lastSweepResult,
                Number(lastSweepStore.Get()) || 0,
            ].join("|");
            return view.Memo("archive-kit-settings", version, () => {
                if (!preview && !previewLoading) {
                    task.spawn(() => computePreview());
                }
                const previewText = previewLoading
                    ? "正在统计…"
                    : preview && preview.error
                      ? "统计失败：" + preview.error
                      : preview
                        ? "当前归档 " + preview.total + " 个，其中 " + preview.count + " 个已超过 " + preview.days + " 天"
                        : "尚未统计";
                const last = Number(lastSweepStore.Get()) || 0;
                const rows = [
                    ui.settingsRow(
                        {
                            id: "archive-kit-auto-delete-enabled",
                            title: "自动删除归档会话",
                            description: "默认关闭。开启后每小时检查一次，仅处理本机服务端已归档且不在打开标签中的会话。",
                        },
                        ui.switch({
                            key: "archive-kit-auto-delete-switch",
                            label: "自动删除归档会话",
                            checked: enabled,
                            onChange: (event) => {
                                enabledStore.Set(event.checked === true);
                                changed.Fire();
                                if (event.checked === true) task.spawn(() => computePreview());
                            },
                        })
                    ),
                    ui.settingsRow(
                        {
                            id: "archive-kit-auto-delete-days",
                            title: "保留天数",
                            description: "按会话的归档时间（time.archived）计算，超过该天数的归档会话会被永久删除。",
                        },
                        ui.select({
                            key: "archive-kit-auto-delete-days-select",
                            value: days,
                            options: DAY_OPTIONS,
                            onChange: (event) => {
                                const next = Number(event.value) || 30;
                                daysStore.Set(next);
                                preview = null;
                                changed.Fire();
                                task.spawn(() => computePreview());
                            },
                        })
                    ),
                ];
                return ui.col({ w: "full", gap: 12, pad: 16 }, [
                    ui.text("归档清理", { size: 18, weight: "semibold" }),
                    ui.text("自动删除本机服务端上已归档的会话。删除会同时删除其子会话，且无法恢复。", { color: "text-weak" }),
                    ui.settingsList({ key: "archive-kit-auto-delete-list" }, rows),
                    ui.row({ w: "full", align: "center", gap: 8 }, [
                        ui.text(previewText, { color: preview && preview.error ? "status-danger" : "text-weak", size: 12 }),
                        ui.spacer({ grow: 1 }),
                        ui.button({
                            text: "刷新统计",
                            size: "small",
                            variant: "outline",
                            disabled: previewLoading,
                            onPress: view.Handler(() => computePreview()),
                        }),
                        ui.button({
                            text: sweeping ? "清理中…" : "立即清理",
                            size: "small",
                            variant: "danger",
                            disabled: sweeping,
                            onPress: view.Handler(() => task.spawn(() => runSweep(true))),
                        }),
                    ]),
                    ui.text(
                        "上次清理：" + (last ? formatTime(last) : "从未") + (lastSweepResult ? "（" + lastSweepResult + "）" : ""),
                        { color: "text-weak", size: 12 }
                    ),
                ]);
            });
        },
    });
});
