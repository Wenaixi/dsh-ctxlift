window.__ModuleLoader__.load({
  id: "dsh-ctxlift",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    let React = require("react");
    let P = require("@deepseek-ai/dsh-client-ui-primitives");
    let e = React.createElement;

    var NS = "dsh-ctxlift";
    var PKG = "dsh-ctxlift";
    var LAYERS = ["globalPolicy","projectClaudePolicy","projectAgentsPolicy","subdirectoriesPolicy"];
    var DEFAULTS = {"globalPreference":"auto","globalPolicy":{"mode":"unlimited","maxBytes":131072},"projectClaudePolicy":{"mode":"truncate","maxBytes":65536},"projectAgentsPolicy":{"mode":"truncate","maxBytes":65536},"subdirectoriesPolicy":{"mode":"truncate","maxBytes":32768}};
    // 与宿主引擎 resolveConfig 共用同一份白名单与下限（src/config.ts 单一事实来源）
    var VALID_MODES = ["unlimited","truncate","disabled"];
    var VALID_PREFERENCES = ["auto","agents","claude","both"];
    var MIN_MAX_BYTES = 128;
    var ZH = {"meta":{"title":"CtxLift 工作区指令管理","description":"精细控制全局、项目根与子目录 AGENTS.md / CLAUDE.md 指令的截断策略，并支持在 Web 端在线编辑全局指令文件。"},"panel.title":"工作区指令精细化截断与全局管理","panel.description":"独立精细控制全局指令、项目根目录 CLAUDE.md 与 AGENTS.md 的截断策略，杜绝原生一刀切丢弃，并支持在 Web 端直接查看与编辑全局守则。","pref.title":"全局指令文件偏好","pref.description":"打破官方硬编码限制，支持全局使用 CLAUDE.md 或两者合并注入","pref.auto":"自动探测 (存在优先)","pref.claude":"全局仅使用 CLAUDE.md","pref.agents":"全局仅使用 AGENTS.md","pref.both":"两者同时载入 (AGENTS + CLAUDE)","policy.globalPolicy.title":"全局指令 (Global)","policy.globalPolicy.desc":"生效于所有会话与项目的全局工作守则（全局指令文件）","policy.projectClaudePolicy.title":"项目根目录 CLAUDE.md","policy.projectClaudePolicy.desc":"项目专属指令核心记忆库","policy.projectAgentsPolicy.title":"项目根目录 AGENTS.md","policy.projectAgentsPolicy.desc":"项目专属代理规范库","policy.subdirectoriesPolicy.title":"子目录指令 (Subdirectories)","policy.subdirectoriesPolicy.desc":"深层子目录中的局部指令文件","policy.mode.unlimited":"不截断 (完整保留)","policy.mode.truncate":"截断 (按字节上限)","policy.mode.disabled":"禁用 (不注入)","policy.bytes":"字节","editor.title":"全局指令文件在线编辑器","editor.size":"大小: {n} 字节","editor.dirty":"未保存草稿","editor.save":"保存更改","editor.saved":"已保存","editor.savedRefreshFailed":"已保存，但界面刷新失败；请重新加载页面或稍后重试","editor.savedNotInjected":"已写入全局指令文件 {file}，但引擎当前未加载该文件，本次修改暂不生效","editor.notInjected":"（引擎当前未加载）","editor.notActiveForEngine":"引擎当前未加载 {file}：写入会成功，但不会进入本会话的上下文","editor.engineInjecting":"引擎当前从 DSH 主目录注入 {n} 份全局指令","editor.error":"保存或加载异常: {msg}","editor.reloadFailed":"重新加载失败","editor.saveFailed":"保存失败","editor.switchFailed":"切换文件失败","editor.confirmSwitch":"当前有未保存的修改，切换文件将丢弃未保存的草稿，是否继续？","editor.conflict":"文件已被其它窗口修改，请重新加载后再保存","editor.reload":"重新加载","editor.placeholder":"在全局指令文件 {file} 中输入全局指令内容...","editor.unreadable":"无法读取该文件（超过大小上限、不是普通文件，或权限/编码问题），请直接编辑磁盘上的文件","state.loading":"加载中...","state.unavailable":"全局指令服务不可用，编辑器已禁用","state.retry":"重试","state.readOnly":"当前环境只读，无法修改配置","toast.saved":"配置已保存","toast.rejected":"保存被拒绝，配置已被服务端更新","config.sectionTitle":"指令截断与全局策略","config.dirty":"配置有未保存修改","config.save":"保存配置","config.reset":"放弃修改","config.conflict":"配置已被其它窗口修改，请重新加载后再保存","config.reload":"重新加载"};
    var EN = {"meta":{"title":"CtxLift Workspace Instructions","description":"Fine-grained truncation policies for global, project-root and subdirectory AGENTS.md / CLAUDE.md instructions, plus a web editor for global instruction files."},"panel.title":"Granular Workspace Instructions","panel.description":"Fine-grained truncation control over global instructions, project CLAUDE.md and AGENTS.md, plus a web editor for global instruction files.","pref.title":"Global Instruction Preference","pref.description":"Breaks the official hard-coded limit: global CLAUDE.md or both files can be injected","pref.auto":"Auto detect (existing wins)","pref.claude":"Global CLAUDE.md only","pref.agents":"Global AGENTS.md only","pref.both":"Load both (AGENTS + CLAUDE)","policy.globalPolicy.title":"Global Instructions","policy.globalPolicy.desc":"Global working rules effective in all sessions (global instruction files)","policy.projectClaudePolicy.title":"Project root CLAUDE.md","policy.projectClaudePolicy.desc":"Project-specific instruction memory","policy.projectAgentsPolicy.title":"Project root AGENTS.md","policy.projectAgentsPolicy.desc":"Project-specific agent rules","policy.subdirectoriesPolicy.title":"Subdirectory Instructions","policy.subdirectoriesPolicy.desc":"Local instruction files in deeper subdirectories","policy.mode.unlimited":"Unlimited (full)","policy.mode.truncate":"Truncate (byte budget)","policy.mode.disabled":"Disabled (not injected)","policy.bytes":"bytes","editor.title":"Global Instruction Editor","editor.size":"Size: {n} bytes","editor.dirty":"Unsaved draft","editor.save":"Save changes","editor.saved":"Saved","editor.savedRefreshFailed":"Saved, but refreshing the editor failed; reload the page or try again later","editor.savedNotInjected":"Written to the global instruction file {file}, but the engine does not load this file now, so the change is not in effect yet","editor.notInjected":" (not loaded by engine)","editor.notActiveForEngine":"The engine does not load {file} now: writing succeeds but it will not enter this session's context","editor.engineInjecting":"The engine injects {n} global instruction files from the DSH home root","editor.error":"Save/load error: {msg}","editor.reloadFailed":"Reload failed","editor.saveFailed":"Save failed","editor.switchFailed":"Switching files failed","editor.confirmSwitch":"Unsaved changes exist. Switching files will discard the draft. Continue?","editor.conflict":"The file was modified by another window; reload before saving","editor.reload":"Reload","editor.placeholder":"Type global instruction content in the global instruction file {file}...","editor.unreadable":"The file cannot be read (over the size limit, not a regular file, or a permission/encoding problem). Edit the file on disk directly.","state.loading":"Loading...","state.unavailable":"Global instruction service unavailable; the editor is disabled","state.retry":"Retry","state.readOnly":"Read-only environment, cannot modify configuration","toast.saved":"Configuration saved","toast.rejected":"Save rejected, configuration was updated on the server","config.sectionTitle":"Instruction & Policy Settings","config.dirty":"Unsaved config changes","config.save":"Save Configuration","config.reset":"Discard Changes","config.conflict":"The configuration was modified by another window; reload before saving","config.reload":"Reload"};

    function fallbackT(key, params) {
      var dict = ZH;
      var text = dict[key] !== undefined ? dict[key] : key;
      if (params) {
        Object.keys(params).forEach(function (name) {
          text = text.split("{" + name + "}").join(String(params[name]));
        });
      }
      return text;
    }
    var t = fallbackT;

    var L = {
      section: { display: "flex", flexDirection: "column", gap: "8px" },
      title: { fontSize: "13px", fontWeight: "600", margin: "0", color: "var(--dsw-alias-label-primary)" },
      hint: { fontSize: "12px", margin: "0", color: "var(--dsw-alias-label-tertiary)" },
      row: {
        display: "flex", justifyContent: "space-between", alignItems: "center",
        flexWrap: "wrap", gap: "8px", padding: "10px 12px",
        borderRadius: "var(--dsw-radius-sm)", border: "1px solid var(--dsw-alias-border-l2)",
        background: "var(--dsw-alias-bg-layer-1)"
      },
      rowText: { display: "flex", flexDirection: "column", gap: "2px" },
      rowName: { fontSize: "13px", fontWeight: "600", color: "var(--dsw-alias-label-primary)" },
      rowDesc: { fontSize: "12px", color: "var(--dsw-alias-label-tertiary)" },
      select: {
        padding: "4px 8px", font: "inherit", borderRadius: "var(--dsw-radius-md)",
        border: "0.5px solid var(--dsw-alias-border-l4)", background: "var(--dsw-alias-bg-layer-3)",
        color: "var(--dsw-alias-label-primary)"
      },
      input: {
        width: "96px", padding: "4px 8px", font: "inherit", textAlign: "right",
        borderRadius: "var(--dsw-radius-md)", border: "0.5px solid var(--dsw-alias-border-l4)",
        background: "var(--dsw-alias-bg-layer-3)", color: "var(--dsw-alias-label-primary)"
      },
      textarea: {
        width: "100%", boxSizing: "border-box", padding: "10px", fontFamily: "var(--ds-font-family-code, monospace)",
        fontSize: "13px", lineHeight: "1.5", borderRadius: "var(--dsw-radius-md)",
        border: "0.5px solid var(--dsw-alias-border-l4)", background: "var(--dsw-alias-bg-layer-3)",
        color: "var(--dsw-alias-label-primary)", resize: "vertical"
      },
      warn: { fontSize: "12px", margin: "0", color: "var(--dsw-alias-state-warn-primary)" }
    };

    /** 最小订阅存储：一个对象 + 一组监听者，够 useSyncExternalStore 用 */
    function createStore(initial) {
      var listeners = new Set();
      var current = initial;
      return {
        getSnapshot: function () { return current; },
        subscribe: function (listener) {
          listeners.add(listener);
          return function () { listeners.delete(listener); };
        },
        set: function (next) {
          current = next;
          listeners.forEach(function (listener) { listener(); });
        }
      };
    }

    /**
     * 本插件向官方网关声明的 Remote 贡献。
     *
     * 必须显式声明并 $mount：浏览器侧 dsh-api-remotes 只遍历编译期写死的官方贡献
     * 清单，第三方不 $mount 就永远没有 remote.<namespace>。
     *
     * 带参方法的每个参数都必须带 codec.mode === "strict"（requireStrictCodec 只认这个，
     * dsh-api-gateway/lib/client.js:2101），否则整个贡献被拒。create 返回一个 parse 恒等
     * 的 TypertSchema 即可；result.decode 省略时网关原样透传。
     */
    /**
     * TypertRemoteValue.create 的契约是「物化出解析器」的工厂，不是值恒等函数
     * （protocol/types.ts: readonly create: () => TypertSchema<Value>）。
     * 写成值恒等时，宿主一旦物化 result 解析器就会在 .parse 上抛 TypeError。
     */
    function createIdentityParser() {
      return { parse: function (value) { return value; } };
    }

    function identityCodec(typeSymbol) {
      return {
        mode: "strict",
        typeSymbol: typeSymbol,
        create: createIdentityParser
      };
    }

    var REMOTE = {
      package: PKG,
      descriptors: [
        {
          id: PKG + "#instructionsGuard/getGlobalInfo",
          service: "instructionsGuard",
          namespace: NS,
          method: "getGlobalInfo",
          invocation: { kind: "direct" },
          parameters: [],
          result: { mode: "strict", typeSymbol: PKG + "/types#GlobalFileResolution", create: createIdentityParser },
          sourceLocation: { file: "src/remote.ts", line: 1, column: 1 }
        },
        {
          id: PKG + "#instructionsGuard/saveGlobalContent",
          service: "instructionsGuard",
          namespace: NS,
          method: "saveGlobalContent",
          invocation: { kind: "direct" },
          parameters: [
            {
              name: "payload",
              wire: "payload",
              source: "json",
              codec: identityCodec(PKG + "/types#SaveGlobalPayload")
            }
          ],
          result: { mode: "strict", typeSymbol: PKG + "/types#SaveGlobalResult", create: createIdentityParser },
          sourceLocation: { file: "src/remote.ts", line: 1, column: 1 }
        },
        {
          id: PKG + "#instructionsGuard/switchGlobalFilename",
          service: "instructionsGuard",
          namespace: NS,
          method: "switchGlobalFilename",
          invocation: { kind: "direct" },
          parameters: [
            {
              name: "payload",
              wire: "payload",
              source: "json",
              codec: identityCodec(PKG + "/types#SwitchGlobalPayload")
            }
          ],
          result: { mode: "strict", typeSymbol: PKG + "/types#SwitchGlobalResult", create: createIdentityParser },
          sourceLocation: { file: "src/remote.ts", line: 1, column: 1 }
        }
      ]
    };

    function createUnavailableGlobalStore() {
      var store = createStore({ status: "unavailable", value: null });
      store.reload = function () {};
      // 与真实 store 同一返回形状：写盘与刷新是两个独立结论，失败原因可为空
      store.save = function () { return Promise.resolve({ saved: false, refreshed: false, conflict: false, error: null }); };
      store.switchTo = function () { return Promise.resolve({ ok: false, error: null }); };
      return store;
    }

    /**
     * 全局指令文件的远程读写通道。
     *
     * 远程方法返回 { ok: true, value } / { ok: false, error } 信封（网关 client 侧
     * lib/client.js:1795-1802），这里自己拆包。$mount 返回前挂载已完成（内部 await fiber），
     * 所以挂载后同步问一次即可，不轮询。
     */
    function createGlobalStore(ctx, namespace) {
      var store = createStore({ status: "loading", value: null });

      // 单调序号：load 与 switchTo 每次发起都领一个 token，回调只在 token 仍是
      // 最新时才写 store。没有它，先发后到的旧响应会覆盖用户最后一次操作的结果
      // （例如保存后的刷新把页签跳回偏好文件，或快速切换时旧页签回写覆盖新页签）。
      var seq = 0;

      function endpoint(method) {
        var ns = ctx.get("remote." + namespace);
        if (ns === null || ns === undefined || typeof ns[method] !== "function") return null;
        return ns;
      }

      function fail(error) {
        store.set({ status: "unavailable", value: null, error: error === undefined ? null : error });
      }

      // 网关信封是 { ok: true, value } / { ok: false, error }：失败时不能把
      // 服务端原因丢掉，否则界面只能显示硬编码的英文兜底，磁盘、权限或回读
      // 校验的真实原因全被吞掉。
      function unwrapError(response) {
        var raw = response ? response.error : undefined;
        if (typeof raw === "string") return raw;
        if (raw && typeof raw.message === "string") return raw.message;
        if (raw === undefined || raw === null) return null;
        return String(raw);
      }

      function unwrap(response) {
        if (response && response.ok === true) return { value: response.value, error: null };
        return { value: undefined, error: unwrapError(response) };
      }

      var load = function () {
        var token = ++seq;
        var ns = endpoint("getGlobalInfo");
        if (ns === null) { fail(null); return Promise.resolve(false); }
        return Promise.resolve(ns.getGlobalInfo()).then(function (response) {
          if (token !== seq) return false;
          var outcome = unwrap(response);
          if (outcome.value === undefined) { fail(outcome.error); return false; }
          store.set({ status: "ready", value: outcome.value });
          return true;
        }).catch(function (err) {
          if (token === seq) fail(err && err.message ? err.message : String(err));
          return false;
        });
      };

      var save = function (filename, text, baseHash) {
        var ns = endpoint("saveGlobalContent");
        if (ns === null) return Promise.resolve({ saved: false, refreshed: false, conflict: false, error: null });
        // baseHash 是编辑器加载时的内容指纹：宿主据此识别「另一个窗口已改过
        // 这份文件」，不一致就拒绝写入而不是整文件覆盖。旧调用方不传时保持原行为。
        var payload = { filename: filename, content: text };
        if (typeof baseHash === "string" && baseHash.length > 0) payload.baseHash = baseHash;
        return Promise.resolve(ns.saveGlobalContent(payload))
          .then(function (response) {
            var outcome = unwrap(response);
            if (outcome.value === undefined || outcome.value.ok !== true) {
              // 冲突是「业务拒绝」而非传输失败：它有自己的提示与重载入口，
              // 不能混进 editor.error 的一般错误分支。
              return {
                saved: false,
                refreshed: false,
                conflict: !!(outcome.value && outcome.value.conflict === true),
                error: outcome.error
              };
            }
            // 保存后停在刚写的文件上，并刷新它的新内容与大小。
            // 写盘与刷新必须分别报告：刷新失败时文件其实已经写进去了，
            // 不能对外说成「保存失败」。
            return Promise.resolve(switchTo(filename)).then(function (switchOutcome) {
              return {
                saved: true,
                refreshed: switchOutcome.ok === true,
                error: switchOutcome.error
              };
            });
          })
          .catch(function (err) {
            return {
              saved: false,
              refreshed: false,
              error: err && err.message ? err.message : String(err)
            };
          });
      };

      // 切换只读不落盘：目标文件不存在时 value.content 就是空串，编辑器直接显示空文本，
      // 用户写好内容再保存时才由 saveGlobalContent 自动创建文件。
      var switchTo = function (target) {
        var token = ++seq;
        var ns = endpoint("switchGlobalFilename");
        if (ns === null) return Promise.resolve({ ok: false, error: null });
        return Promise.resolve(ns.switchGlobalFilename({ target: target }))
          .then(function (response) {
            var outcome = unwrap(response);
            if (outcome.value === undefined) {
              // 切换失败不能把整个编辑器打成 unavailable：组件会在 info 变化时
              // 重置草稿，一次瞬时 RPC 失败就会毁掉未保存内容。保留上一次 ready
              // 快照，只把错误交给调用方展示。
              return { ok: false, error: outcome.error };
            }
            // 迟到的旧响应不得覆盖更新的页签/加载结果
            if (token === seq) store.set({ status: "ready", value: outcome.value });
            return { ok: true, error: null };
          })
          .catch(function (err) {
            // 同上：catch 里也不 fail()，快照保持可用，用户可以直接重试。
            return { ok: false, error: err && err.message ? err.message : String(err) };
          });
      };

      store.reload = load;
      store.save = save;
      store.switchTo = switchTo;
      load();
      return store;
    }

    /**
     * 取某层策略的展示值：与宿主引擎 resolveConfig 同口径归一。
     * Config 是 Schema.any()，非法值确实能到达面板；只判 typeof 会把
     * mode:'Truncate'、maxBytes:25 这类引擎并不采用的值当成生效值展示。
     */
    function policyOf(config, layer) {
      var fallback = DEFAULTS[layer];
      var raw = config && config[layer];
      if (!raw || typeof raw !== "object") return { mode: fallback.mode, maxBytes: fallback.maxBytes };
      return {
        mode: VALID_MODES.indexOf(raw.mode) !== -1 ? raw.mode : fallback.mode,
        maxBytes: typeof raw.maxBytes === "number" && isFinite(raw.maxBytes) && raw.maxBytes >= MIN_MAX_BYTES
          ? Math.floor(raw.maxBytes)
          : fallback.maxBytes
      };
    }

    function CtxliftConfigPanel(props) {
      var snapshot = props.useCtxliftConfig(function (s) { return s; });
      var globalState = props.useCtxliftGlobal(function (s) { return s; });

      var busyPair = React.useState(false);
      var busy = busyPair[0];
      var setBusy = busyPair[1];
      var notePair = React.useState(null);
      var note = notePair[0];
      var setNote = notePair[1];
      // 配置保存的反馈必须落在配置区自己的 live region：与文件编辑器共用 note 时，
      // 配置保存的成败会被当作编辑器状态播报，随后一次页签切换又把它清掉。
      var configNotePair = React.useState(null);
      var configNote = configNotePair[0];
      var setConfigNote = configNotePair[1];
      // 编辑器提示的来源标记：自动重试/重载成功只清对应来源，配置区 configNote 不受影响。
      var noteKindRef = React.useRef(null);
      var setEditorNote = function (kind, text) {
        noteKindRef.current = kind;
        setNote(text);
      };

      var writable = snapshot.writable === true && snapshot.status === "ready";
      var config = snapshot.value || {};

      // Remote 的三态必须显式建模：loading 时数据还没到，unavailable 时读写都不可用。
      // 两种情况下注入清单都是未知的，若照常渲染页签就会谎报「引擎当前未加载」，
      // 而保存/切换在 info 为空时又是静默 return，用户只看到错误结论、收不到反馈。
      var globalStatus = globalState.status;
      var editorReady = globalStatus === "ready";
      var info = globalState.value;
      // 文件存在但编辑器读不到（超过源上限等）：content 恒为空串，绝不能当成
      // 空文件去编辑和保存，否则一次保存就把磁盘上的大文件覆盖掉。
      var unreadable = editorReady && info !== null && info !== undefined && info.readable === false;
      var basePair = React.useState("");
      var base = basePair[0];
      var setBase = basePair[1];
      // 与 base 同步更新的内容指纹：保存时原样回传给宿主做陈旧写入检测。
      var baseHashPair = React.useState("");
      var baseHash = baseHashPair[0];
      var setBaseHash = baseHashPair[1];
      // 最近一次保存因「文件已被其它窗口修改」被拒：保存按钮锁定，直到重新加载。
      var saveConflictPair = React.useState(false);
      var saveConflict = saveConflictPair[0];
      var setSaveConflict = saveConflictPair[1];
      var draftPair = React.useState("");
      var draft = draftPair[0];
      var setDraft = draftPair[1];
      // 最近一次真正应用到 base/draft 的服务端快照指纹（文件名 + 内容哈希）。
      var lastAppliedPair = React.useRef(null);
      // 草稿的「父版本」指纹：第一次偏离基准时记下当时的 baseHash。冲突期间
      // base/baseHash 会被推进到外部快照，只有磁盘回到这个父版本，冲突才算
      // 事实上被解决；磁盘停在外部版本时解禁会让保存覆盖另一个窗口的写入。
      var draftBaseHashRef = React.useRef(null);
      // 用户点了「重新加载」：下一次快照同步必须无条件覆盖草稿并清除冲突，
      // 不能被下面「保留未保存草稿」的守卫拦下。
      var forceReloadRef = React.useRef(false);
      // 写盘成功但随后的刷新失败：磁盘已是新内容，界面基准却仍是旧的。
      // 此时再保存会拿旧指纹被宿主判成「其它窗口已修改」，所以锁定保存直到刷新成功。
      var refreshPendingPair = React.useState(false);
      var refreshPending = refreshPendingPair[0];
      var setRefreshPending = refreshPendingPair[1];

      React.useEffect(function () {
        // 强制重载标记只对本次快照生效：入口即消费，避免不可读快照或失败的
        // 重载把标记残留到下一次自动刷新，被误当成用户主动重载。
        var forced = forceReloadRef.current === true;
        forceReloadRef.current = false;
        // 不可读时 content 是空串而非真实内容：若照常重置，会把用户的未保存
        // 草稿抹成空。保留草稿，编辑区已禁用，用户仍可切到另一份文件。
        if (info && info.readable === false) return;
        var text = info && typeof info.content === "string" ? info.content : "";
        var hash = info && typeof info.contentHash === "string" ? info.contentHash : "";
        var filename = info && info.activeFilename ? info.activeFilename : "";
        var key = filename + "\u0000" + hash;
        var previous = lastAppliedPair.current;
        var changed = previous !== key;
        // 只有「同一份文件」的快照变化才可能是外部改动；切换页签是用户已确认
        // 放弃草稿的动作，必须照常应用新文件内容，不能被下面的守卫拦下。
        var sameFile = changed && typeof previous === "string" && previous.indexOf(filename + "\u0000") === 0;
        lastAppliedPair.current = key;
        // 保存配置成功后的自动刷新会按当前页签重拉，磁盘内容没变时快照指纹也不变。
        // 这种「新快照」不是用户动作的结果：草稿未保存时必须原样保留，不能被清空。
        // 同一快照再次到达只证明磁盘停在「最近一次应用的版本」上；它等于加载时版本
        // 才算冲突事实上已解决。冲突期间 baseHash 已被下个分支推进到外部快照，
        // 若此处无条件解禁，保存会拿与磁盘一致的 baseHash 提交、覆盖另一窗口的写入，
        // 所以必须比对草稿的父版本（draftBaseHashRef）。否则「重新加载」拉回同一份
        // 外部内容后界面永远停在冲突态，保存被永久禁用。
        if (!forced && !changed && draft !== base) {
          if (saveConflict && draftBaseHashRef.current !== null && hash !== draftBaseHashRef.current) return;
          setSaveConflict(false);
          setRefreshPending(false);
          if (noteKindRef.current === "conflict" || noteKindRef.current === "refreshFailed" || noteKindRef.current === "reloadError") {
            noteKindRef.current = null;
            setNote(null);
          }
          return;
        }
        // 磁盘被其它窗口改过而草稿未保存：不能静默覆盖草稿，转为冲突态交给用户决定。
        // 磁盘内容恰好等于草稿时（保存后的正常刷新）不算丢失，照常推进基准。
        if (!forced && sameFile && draft !== base && text !== draft) {
          setBase(text);
          setBaseHash(hash);
          setSaveConflict(true);
          setEditorNote("conflict", t("editor.conflict"));
          return;
        }
        setBase(text);
        setBaseHash(hash);
        setDraft(text);
        // 草稿被服务端快照整体替换，父版本记录随之作废（下一次编辑重新记录）。
        draftBaseHashRef.current = null;
        // 新的服务端快照 = 冲突已被重新加载解决（或换了页签/保存成功），
        // 旧冲突提示不得跟到新页面上。
        setSaveConflict(false);
        setRefreshPending(false);
        if (noteKindRef.current === "conflict" || noteKindRef.current === "refreshFailed" || noteKindRef.current === "reloadError") {
          noteKindRef.current = null;
          setNote(null);
        }
      }, [info]);

      var dirty = draft !== base;

      function normalizeConfig(c) {
        var raw = c || {};
        var res = {
          globalPreference: VALID_PREFERENCES.indexOf(raw.globalPreference) !== -1
            ? raw.globalPreference
            : DEFAULTS.globalPreference
        };
        for (var i = 0; i < LAYERS.length; i++) {
          res[LAYERS[i]] = policyOf(raw, LAYERS[i]);
        }
        return res;
      }

      var serverConfig = React.useMemo(function () {
        return normalizeConfig(config);
      }, [config]);

      // 草稿必须带着「创建草稿那一刻」的 revision：宿主 ConfigFormController.mutate
      // 收到 expectedRevision 时优先用它做乐观并发控制（config-form.ts:129-134）。
      // 保存时现取 snapshot.revision，会把草稿期间别人的并发修改静默覆盖掉。
      var configDraftPair = React.useState(null);
      var configDraftState = configDraftPair[0];
      var setConfigDraftState = configDraftPair[1];
      var configDraft = configDraftState ? configDraftState.config : null;
      // 冲突草稿：它携带的 revision 已过期，任何提交都必然再失败一次。
      var configConflicted = !!(configDraftState && configDraftState.conflicted === true);

      var currentConfig = configDraft || serverConfig;

      var configDirty = React.useMemo(function () {
        if (!configDraft) return false;
        if (configDraft.globalPreference !== serverConfig.globalPreference) return true;
        for (var i = 0; i < LAYERS.length; i++) {
          var l = LAYERS[i];
          if (configDraft[l].mode !== serverConfig[l].mode) return true;
          if (configDraft[l].maxBytes !== serverConfig[l].maxBytes) return true;
        }
        return false;
      }, [configDraft, serverConfig]);

      var sameConfig = function (a, b) {
        if (a.globalPreference !== b.globalPreference) return false;
        for (var i = 0; i < LAYERS.length; i++) {
          var l = LAYERS[i];
          if (a[l].mode !== b[l].mode || a[l].maxBytes !== b[l].maxBytes) return false;
        }
        return true;
      };

      var setPreferenceDraft = function (pref) {
        setConfigDraftState(function (prev) {
          var baseConfig = prev ? prev.config : serverConfig;
          var updated = Object.assign({}, baseConfig, { globalPreference: pref });
          // 改回与服务器配置相等时不保留带旧 revision 的隐藏草稿。
          if (sameConfig(updated, serverConfig)) return null;
          return {
            config: updated,
            // 首次建草稿时记下当时的 revision；后续编辑沿用同一基准，
            // 这样并发写入才会被宿主判定为冲突而不是被旧草稿覆盖。
            revision: prev ? prev.revision : snapshot.revision,
            // 继续编辑不能让冲突草稿「复活」：旧 revision 依旧是过期的。
            conflicted: prev ? prev.conflicted === true : false
          };
        });
      };

      var writePolicyDraft = function (layer, next) {
        setConfigDraftState(function (prev) {
          var baseConfig = prev ? prev.config : serverConfig;
          var updated = Object.assign({}, baseConfig);
          updated[layer] = { mode: next.mode, maxBytes: next.maxBytes };
          if (sameConfig(updated, serverConfig)) return null;
          return {
            config: updated,
            revision: prev ? prev.revision : snapshot.revision,
            conflicted: prev ? prev.conflicted === true : false
          };
        });
      };

      var saveConfig = function () {
        // 冲突草稿禁止提交：它的 revision 永远过时，再点只会重复同一次失败。
        if (!configDirty || busy || !writable || configConflicted) return;
        var ops = [];
        if (currentConfig.globalPreference !== serverConfig.globalPreference) {
          ops.push({ op: "set", path: ["globalPreference"], value: currentConfig.globalPreference });
        }
        for (var i = 0; i < LAYERS.length; i++) {
          var l = LAYERS[i];
          if (currentConfig[l].mode !== serverConfig[l].mode || currentConfig[l].maxBytes !== serverConfig[l].maxBytes) {
            ops.push({ op: "set", path: [l], value: currentConfig[l] });
          }
        }
        if (ops.length === 0) {
          setConfigDraftState(null);
          return;
        }
        setBusy(true);
        setConfigNote(null);
        // 用草稿创建时的 revision 提交：并发冲突必须暴露给用户，而不是拿最新
        // revision 重试，把别人在这期间的修改静默覆盖掉。
        var expectedRevision = configDraftState ? configDraftState.revision : snapshot.revision;
        props.mutate(ops, expectedRevision).then(function (landed) {
          setBusy(false);
          if (landed) {
            setConfigDraftState(null);
            setConfigNote(t("toast.saved"));
            // 偏好与全局策略可能刚变，「引擎当前加载了哪几份」必须立即按新值
            // 重算：否则页签的 notInjected 后缀会停在旧结论上，诱导用户去编辑
            // 一份其实并不生效的文件（静默失效）。复用现有刷新路径，不新增轮询。
            reloadEditor();
          } else {
            // 保留草稿：用户还要看得到自己的修改，并自行决定是否放弃。
            // 同时锁定为冲突态：旧 revision 再提交必然重复失败，保存按钮必须禁用，
            // 直到用户显式重新加载。
            setConfigDraftState(function (prev) {
              return prev ? Object.assign({}, prev, { conflicted: true }) : prev;
            });
            setConfigNote(t("toast.rejected"));
          }
        }).catch(function (err) {
          // RPC 抛错（宿主重启、连接断开）时也必须解锁 UI：否则 busy 永不复位，
          // 整个卡片从此不可操作。
          setBusy(false);
          setConfigNote(t("editor.error", { msg: err && err.message ? err.message : String(err) }));
        });
      };

      var resetConfig = function () {
        setConfigDraftState(null);
      };

      var reloadConfig = function () {
        // 冲突的唯一安全出口：丢弃过期草稿，回到服务端最新快照。
        // 不把最新 revision 塞回旧草稿，那等于替用户决定覆盖别人的修改。
        setConfigDraftState(null);
        setConfigNote(null);
      };

      var renderPolicyRow = function (layer) {
        var policy = currentConfig[layer];
        var rowKey = "policy." + layer;
        // maxBytes 的受控输入稿：编辑途中必然出现 "2" / "25" 这类暂时不合法的值。
        // 若直接以 policy.maxBytes 为 value 并在 onChange 里拒绝，React 会把 DOM 值
        // 弹回旧值，用户连清空重输都做不到。草稿永远跟随输入，只有在值合法或
        // 失焦时才写回配置。四个层固定顺序调用，hook 顺序稳定。
        var maxBytesPair = React.useState(String(policy.maxBytes));
        var maxBytesDraft = maxBytesPair[0];
        var setMaxBytesDraft = maxBytesPair[1];
        React.useEffect(function () {
          setMaxBytesDraft(String(policy.maxBytes));
          // mode 也必须是依赖：truncate → unlimited → truncate 往返时 maxBytes 没变，
          // 但输入框在中间被卸载过，重新出现时必须回到配置里的确定值，而不是
          // 保留往返前输了一半的非法中间值。
        }, [policy.maxBytes, policy.mode]);
        var commitMaxBytes = function (raw) {
          var next = Number(raw);
          if (!Number.isFinite(next) || next < MIN_MAX_BYTES) return false;
          var value = Math.floor(next);
          // 与当前层配置相等（如仅失焦、未改值）不创建隐藏草稿。
          if (value !== policy.maxBytes) writePolicyDraft(layer, { mode: policy.mode, maxBytes: value });
          return true;
        };
        return e(
          "div",
          { key: layer, style: L.row },
          e(
            "div",
            { style: L.rowText },
            e("span", { style: L.rowName }, t(rowKey + ".title")),
            e("span", { style: L.rowDesc }, t(rowKey + ".desc"))
          ),
          e(
            "div",
            { style: { display: "flex", alignItems: "center", gap: "8px" } },
            e(
              "select",
              {
                value: policy.mode,
                disabled: busy || !writable,
                style: L.select,
                "aria-label": t(rowKey + ".title"),
                onChange: function (event) {
                  writePolicyDraft(layer, { mode: event.target.value, maxBytes: policy.maxBytes });
                }
              },
              e("option", { value: "unlimited" }, t("policy.mode.unlimited")),
              e("option", { value: "truncate" }, t("policy.mode.truncate")),
              e("option", { value: "disabled" }, t("policy.mode.disabled"))
            ),
            policy.mode === "truncate"
              ? e(
                  "div",
                  { style: { display: "flex", alignItems: "center", gap: "4px" } },
                  e("input", {
                    type: "number",
                    min: MIN_MAX_BYTES,
                    step: 1024,
                    value: maxBytesDraft,
                    disabled: busy || !writable,
                    style: L.input,
                    // 四层都可能是 truncate，可访问名必须带层标题才能区分正在改哪一层
                    "aria-label": t(rowKey + ".title") + " " + t("policy.bytes"),
                    onChange: function (event) {
                      var raw = event.target.value;
                      setMaxBytesDraft(raw);
                      commitMaxBytes(raw);
                    },
                    onBlur: function () {
                      // 失焦时收拾不合法的中间值（空串、25 等），回到配置里的确定值
                      if (!commitMaxBytes(maxBytesDraft)) setMaxBytesDraft(String(policy.maxBytes));
                    }
                  }),
                  e("span", { style: L.hint }, t("policy.bytes"))
                )
              : null
          )
        );
      };

      // 同步读 store 快照：保存内部已经 switchTo 刷新了 store，而 then 回调
      // 早于 useEffect 执行，渲染闭包与 ref 都可能是过期值。getSnapshot 是同步的，
      // 能读到刷新后的真实状态。
      var latestInfo = function () {
        var snapshot = typeof props.readGlobal === "function" ? props.readGlobal() : null;
        return (snapshot && snapshot.value) || info;
      };

      // 所有手动/自动刷新共用的唯一异步出口：失败展示具体原因（自动重试且无具体
      // 原因时保留通用刷新失败文案）；成功只清刷新/冲突/重载错误来源的旧提示，
      // 不误清“已保存”或保存/切换失败等其它来源提示。配置区 configNote 不受影响。
      var reloadEditor = function () {
        if (typeof props.reloadGlobal !== "function") {
          setEditorNote("reloadError", t("editor.error", { msg: t("editor.reloadFailed") }));
          return Promise.resolve({ ok: false, error: t("editor.reloadFailed") });
        }
        return Promise.resolve().then(function () { return props.reloadGlobal(); }).then(function (outcome) {
          if (outcome === false || (outcome && outcome.ok === false)) {
            var reason = outcome && typeof outcome.error === "string" && outcome.error.length > 0 ? outcome.error : "";
            if (reason) setEditorNote("reloadError", t("editor.error", { msg: reason }));
            else if (noteKindRef.current !== "refreshFailed") setEditorNote("reloadError", t("editor.error", { msg: t("editor.reloadFailed") }));
            return { ok: false, error: reason || t("editor.reloadFailed") };
          }
          if (noteKindRef.current === "refreshFailed" || noteKindRef.current === "conflict" || noteKindRef.current === "reloadError") {
            noteKindRef.current = null;
            setNote(null);
          }
          return { ok: true };
        }, function (err) {
          var reason = err && err.message ? err.message : String(err);
          setEditorNote("reloadError", t("editor.error", { msg: reason }));
          return { ok: false, error: reason };
        });
      };

      var saveFile = function () {
        if (!info || busy || !editorReady || info.readable === false) return;
        setBusy(true);
        noteKindRef.current = null;
        setNote(null);
        props.saveGlobal(info.activeFilename, draft, baseHash).then(function (outcome) {
          setBusy(false);
          var saved = outcome !== null && typeof outcome === "object" && outcome.saved === true;
          if (!saved) {
            // 冲突：磁盘上已是另一个窗口的版本。保留草稿，提示并提供重新加载；
            // 只有重新加载拿到新 info 后才更新 base/baseHash（见上面的 effect）。
            if (outcome && outcome.conflict === true) {
              setSaveConflict(true);
              setEditorNote("conflict", t("editor.conflict"));
              return;
            }
            // 服务端错误（磁盘、权限、回读校验）必须原样展示，locale 只做兜底。
            var reason = outcome && typeof outcome.error === "string" && outcome.error.length > 0
              ? outcome.error
              : t("editor.saveFailed");
            setEditorNote("error", t("editor.error", { msg: reason }));
            return;
          }
          if (outcome.refreshed !== true) {
            // 写盘成功、只是随后的状态刷新失败：如实说明并主动重新拉取。
            // 不能报成「保存失败」，也不能假装界面已是最新。基准未推进前再保存
            // 会被宿主用旧指纹误判成冲突，因此同时锁定保存直到刷新成功。
            setEditorNote("refreshFailed", t("editor.savedRefreshFailed"));
            setRefreshPending(true);
            reloadEditor();
            return;
          }
          // 保存成功不等于引擎已生效：若这一份文件当前不在引擎的注入清单里，
          // 必须把「写进去了但引擎没加载」明说，否则用户以为改完就生效。
          var latest = latestInfo();
          var filename = latest && typeof latest.activeFilename === "string"
            ? latest.activeFilename
            : activeFilename;
          var injected = latest && Array.isArray(latest.injectedFilenames) ? latest.injectedFilenames : [];
          var active = latest && typeof latest.activeForEngine === "boolean"
            ? latest.activeForEngine
            : injected.indexOf(filename) !== -1;
          setEditorNote("saved", active === false
            ? t("editor.savedNotInjected", { file: filename })
            : t("editor.saved"));
        }).catch(function (err) {
          setBusy(false);
          setEditorNote("error", t("editor.error", { msg: err && err.message ? err.message : String(err) }));
        });
      };

      var switchFile = function (target) {
        if (!info || busy || !editorReady || info.activeFilename === target) return;
        if (dirty && !confirm(t("editor.confirmSwitch"))) return;
        setBusy(true);
        noteKindRef.current = null;
        setNote(null);
        props.switchGlobal(target).then(function (outcome) {
          setBusy(false);
          if (!outcome || outcome.ok !== true) {
            var reason = outcome && typeof outcome.error === "string" && outcome.error.length > 0
              ? outcome.error
              : t("editor.switchFailed");
            setEditorNote("error", t("editor.error", { msg: reason }));
          }
        }).catch(function (err) {
          setBusy(false);
          setEditorNote("error", t("editor.error", { msg: err && err.message ? err.message : String(err) }));
        });
      };

      // 「重新加载」是用户主动放弃当前草稿的动作：置位强制标记，让 info 同步
      // effect 跳过「保留草稿」的守卫，直接覆盖草稿并清除冲突。
      var requestReload = function () {
        forceReloadRef.current = true;
        reloadEditor().then(function (outcome) {
          // 重载失败时快照不会变，effect 不会运行去消费标记：必须就地撤销，
          // 否则下一次自动刷新会被误当成用户主动重载而覆盖草稿。成功时保留
          // 标记给被动 effect 消费，避免尚未重渲染前被误当成自动刷新。
          if (!outcome.ok) forceReloadRef.current = false;
        });
      };

      var activeFilename = info && typeof info.activeFilename === "string" ? info.activeFilename : "AGENTS.md";
      var sizeBytes = info && typeof info.sizeBytes === "number" ? info.sizeBytes : 0;
      // 引擎的全局加载口径由宿主侧唯一出口判定，前端只负责如实展示，不自己反推。
      // 只有 ready 的快照才有资格谈「加载了没有」：loading/unavailable 时清单未知，
      // 不能拿空数组冒充「引擎当前未加载」。
      var injectedFilenames = editorReady && info && Array.isArray(info.injectedFilenames)
        ? info.injectedFilenames
        : [];
      var activeForEngine = editorReady
        ? (info && typeof info.activeForEngine === "boolean"
            ? info.activeForEngine
            : (injectedFilenames.indexOf(activeFilename) !== -1))
        : false;
      var injectedCount = injectedFilenames.length;

      return e(
        "div",
        {
          style: { display: "flex", flexDirection: "column", gap: "16px", maxWidth: "880px" },
          "aria-busy": globalStatus === "loading" ? true : undefined
        },
        e("h3", { style: { margin: "0", fontSize: "15px", fontWeight: "600", color: "var(--dsw-alias-label-primary)" } }, t("panel.title")),
        e("p", { style: L.hint }, t("panel.description")),

        e(
          "div",
          { style: { display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px", marginTop: "4px" } },
          e("span", { style: L.title }, t("config.sectionTitle")),
          e(
            "div",
            { style: { display: "flex", alignItems: "center", gap: "8px" } },
            configDirty ? e("span", { style: L.warn }, t("config.dirty")) : null,
            // 冲突必须常驻可见：它解释了为什么「保存配置」点不动。
            configConflicted ? e("span", { style: L.warn, role: "alert" }, t("config.conflict")) : null,
            configConflicted
              ? e("button", {
                  type: "button",
                  style: L.select,
                  onClick: reloadConfig
                }, t("config.reload"))
              : null,
            configDirty
              ? e("button", {
                  type: "button",
                  disabled: busy || !writable,
                  style: L.select,
                  onClick: resetConfig
                }, t("config.reset"))
              : null,
            e(P.Button, {
              variant: "primary",
              size: "sm",
              // 冲突草稿的 revision 已过期，提交必然失败：直接禁用到重新加载为止。
              disabled: busy || !configDirty || !writable || configConflicted,
              onClick: saveConfig
            }, t("config.save")),
            // 配置区自己的 live region：常驻（空文本也保留节点，读屏只在无障碍树
            // 里已有区域内容变化时播报），与文件编辑器的提示互不串台。区分名字
            // 让两个播报区在无障碍树里可辨。
            e("p", { style: L.hint, role: "status", "aria-live": "polite", "aria-label": t("config.sectionTitle") }, configNote || "")
          )
        ),

        e(
          "div",
          { style: L.row },
          e(
            "div",
            { style: L.rowText },
            e("span", { style: L.rowName }, t("pref.title")),
            e("span", { style: L.rowDesc }, t("pref.description"))
          ),
          e(
            "select",
            {
              value: currentConfig.globalPreference,
              disabled: busy || !writable,
              style: L.select,
              "aria-label": t("pref.title"),
              onChange: function (event) { setPreferenceDraft(event.target.value); }
            },
            e("option", { value: "auto" }, t("pref.auto")),
            e("option", { value: "claude" }, t("pref.claude")),
            e("option", { value: "agents" }, t("pref.agents")),
            e("option", { value: "both" }, t("pref.both"))
          )
        ),

        e("div", { style: L.section }, LAYERS.map(renderPolicyRow)),

        e(
          "div",
          { style: Object.assign({}, L.section, { marginTop: "8px" }) },
          e(
            "div",
            { style: { display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" } },
            e(
              "div",
              { style: { display: "flex", alignItems: "center", gap: "8px" } },
              e("span", { style: L.title }, t("editor.title")),
              e("button", {
                type: "button",
                disabled: busy || !editorReady,
                "aria-pressed": editorReady && activeFilename === "AGENTS.md",
                style: L.select,
                onClick: function () { switchFile("AGENTS.md"); }
              },
                "AGENTS.md",
                editorReady && injectedFilenames.indexOf("AGENTS.md") === -1 ? t("editor.notInjected") : null),
              e("button", {
                type: "button",
                disabled: busy || !editorReady,
                "aria-pressed": editorReady && activeFilename === "CLAUDE.md",
                style: L.select,
                onClick: function () { switchFile("CLAUDE.md"); }
              },
                "CLAUDE.md",
                editorReady && injectedFilenames.indexOf("CLAUDE.md") === -1 ? t("editor.notInjected") : null),
              // both 偏好下引擎注入两份，一次只能展开一份，这里如实报份数
              editorReady && injectedCount > 1 ? e("span", { style: L.hint }, t("editor.engineInjecting", { n: injectedCount })) : null
            ),
            e(
              "div",
              { style: { display: "flex", alignItems: "center", gap: "8px" } },
              editorReady ? e("span", { style: L.hint }, t("editor.size", { n: sizeBytes })) : null,
              dirty ? e("span", { style: L.warn }, t("editor.dirty")) : null,
              // 冲突时再点保存只会拿同一个过期指纹重复失败：先禁用，逼用户重新加载。
              // refreshPending 同理：写盘已成功但基准还没刷新，再保存会被误判冲突。
              e(P.Button, { variant: "primary", size: "sm", disabled: busy || !editorReady || unreadable || !dirty || saveConflict || refreshPending, onClick: saveFile }, t("editor.save"))
            )
          ),
          // 失败原因必须原样展示（磁盘、权限、回读校验），并给一个真正会重新拉取的重试入口；
          // 固定文案 + 无入口会让一次瞬时失败把编辑器锁死整个会话。
          globalStatus === "unavailable"
            ? e(
                "div",
                { style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } },
                e(
                  "p",
                  { style: L.warn, role: "alert" },
                  t("state.unavailable"),
                  globalState.error ? " " + t("editor.error", { msg: globalState.error }) : null
                ),
                globalState.error
                  ? e("button", {
                      type: "button",
                      style: L.select,
                      onClick: function () {
                        reloadEditor();
                      }
                    }, t("state.retry"))
                  : null
              )
            : null,
          unreadable ? e("p", { style: L.warn, role: "alert" }, t("editor.unreadable")) : null,
          e("textarea", {
            rows: 14,
            value: draft,
            placeholder: t("editor.placeholder", { file: activeFilename }),
            style: L.textarea,
            // 通用标题不足以说明正在编辑哪份文件（AGENTS.md / CLAUDE.md 两个页签共用它）
            "aria-label": t("editor.title") + " " + activeFilename,
            // 保存期间禁止继续输入：在途草稿会被随后到达的服务端内容覆盖；
            // Remote 未就绪或文件不可读时也没有可写的目标。
            disabled: busy || !editorReady || unreadable,
            onChange: function (event) {
              var next = event.target.value;
              // 记录草稿的父版本：第一次偏离基准时记下当时的 baseHash，之后继续
              // 编辑不改变它；草稿改回等于基准时清空。冲突解除只认这个版本。
              if (next === base) draftBaseHashRef.current = null;
              else if (draft === base) draftBaseHashRef.current = baseHash;
              setDraft(next);
            }
          }),
          // live region 必须常驻：读屏只在无障碍树里已有的区域发生内容变化时
          // 才会播报，与文案同时挂载等于永远收不到保存结果。空文本时保留占位，
          // 不能用 display:none 隐藏（那会把区域移出无障碍树）。
          e("p", { style: L.hint, role: "status", "aria-live": "polite", "aria-label": t("editor.title") }, note || (globalStatus === "loading" ? t("state.loading") : "")),
          // 冲突的唯一出口：重新拉取当前页签，拿到磁盘最新内容后才更新 baseHash。
          saveConflict
            ? e("button", {
                type: "button",
                style: L.select,
                onClick: requestReload
              }, t("editor.reload"))
            : null,
          // 写盘成功但刷新失败：基准未同步，保存被锁定，这里给出唯一的恢复出口。
          refreshPending
            ? e("button", {
                type: "button",
                style: L.select,
                onClick: requestReload
              }, t("editor.reload"))
            : null,
          editorReady && activeForEngine === false
            ? e("p", { style: L.warn, role: "alert" }, t("editor.notActiveForEngine", { file: activeFilename }))
            : null,
          !writable && snapshot.status === "ready" ? e("p", { style: L.warn, role: "alert" }, t("state.readOnly")) : null
        )
      );
    }

    async function apply(ctx) {
      // 先把 Remote 贡献挂到官方网关：命名空间不会自动出现，必须显式 $mount。
      // 顺序是关键：先拿到 mountPromise、先登记 effect，最后才 await。卸载若发生在
      // 挂载窗口内，disposer 已经存在，并会等挂载完成后撤销贡献（对齐官方
      // mountImport 的 await unmountRemote 写法），而不是把卸载 Promise 丢掉。
      var mountPromise = ctx.remote.$mount(REMOTE).catch(function (error) {
        if (ctx.logger) ctx.logger.warn("[dsh-ctxlift] remote 贡献挂载失败（全局文件编辑器将不可用）: " + String(error));
        return null;
      });
      ctx.effect(function () {
        return function () { return mountPromise.then(function (m) { return m ? m() : undefined; }); };
      }, "dsh-ctxlift: remote contribution");

      ctx.effect(function () {
        return ctx.locale.register(NS, { zh: ZH, en: EN });
      }, "dsh-ctxlift: dictionaries");

      // 模块级 t 绑定由 effect 管理：卸载时恢复默认实现，不让旧 ctx 的
      // 绑定函数被进程继续持有（与宿主入口的指令文件缓存清理同一原则）。
      ctx.effect(function () {
        t = ctx.locale.bind(NS);
        return function () { t = fallbackT; };
      }, "dsh-ctxlift: locale binding");

      var mounted = await mountPromise;

      // 挂载窗口内可能已发生热卸载：cordis 对已销毁 fiber 上新建 effect 抛
      // INACTIVE_EFFECT。官方 locale 客户端在 await 之后同样检查 uid === null
      // 并直接返回（packages/client/locale/src/client/index.ts）。
      if (ctx.fiber && ctx.fiber.uid === null) return;

      var scope = ctx.configForms.get(NS);
      var globalStore = mounted === null ? createUnavailableGlobalStore() : createGlobalStore(ctx, NS);

      // 数据面经 inject 提供：组件只从 props 消费，不触碰 ctx（渲染器铁律）
      var formStore = {
        getSnapshot: function () { return scope.getSnapshot(); },
        subscribe: function (listener) { return scope.subscribe(listener); }
      };
      var face = function () {
        return {
          hooks: { ctxliftConfig: formStore, ctxliftGlobal: globalStore },
          mutate: function (ops, revision) { return scope.mutate(ops, revision); },
          saveGlobal: function (filename, text, baseHash) { return globalStore.save(filename, text, baseHash); },
          switchGlobal: function (target) { return globalStore.switchTo(target); },
          // 异步回调必须能同步读到 store 的最新快照，而不是渲染时捕获的闭包
          readGlobal: function () { return globalStore.getSnapshot(); },
          // 刷新必须停在当前页签：getGlobalInfo 按 globalPreference 解析文件，
          // 直接 load 会把用户切到的另一份文件跳回偏好文件。
          reloadGlobal: function () {
            var snapshot = globalStore.getSnapshot();
            var value = snapshot ? snapshot.value : null;
            if (value && typeof value.activeFilename === "string") {
              return globalStore.switchTo(value.activeFilename);
            }
            return globalStore.reload();
          }
        };
      };

      // whileServed：宿主没有服务该命名空间时整张卡片不出现，页面上不留痕迹
      ctx.effect(function () {
        return ctx.configForms.whileServed([NS], function () {
          return ctx.slots.inject("plugins.bundle.config", function () {
            return ctx.slots.register(
              { name: "plugins.bundle.config", key: PKG, locale: NS, inject: face },
              CtxliftConfigPanel
            );
          });
        });
      }, "dsh-ctxlift: config card");
    }

    exports.apply = apply;
    exports.inject = ["slots", "locale", "configForms", "remote"];
    return module.exports;
  }
});
