/**
 * 全局指令文件读写服务（宿主侧 Typert Remote）
 *
 * 为什么继承 TypertRemoteService：网关按服务上的 typertRemote 绑定自动发现端点，
 * 不需要任何手工 register 调用。类构造即向 Context 注册，随 fiber 卸载而消失。
 */
var __runInitializers = (this && this.__runInitializers) || function (thisArg, initializers, value) {
    var useValue = arguments.length > 2;
    for (var i = 0; i < initializers.length; i++) {
        value = useValue ? initializers[i].call(thisArg, value) : initializers[i].call(thisArg);
    }
    return useValue ? value : void 0;
};
var __esDecorate = (this && this.__esDecorate) || function (ctor, descriptorIn, decorators, contextIn, initializers, extraInitializers) {
    function accept(f) { if (f !== void 0 && typeof f !== "function") throw new TypeError("Function expected"); return f; }
    var kind = contextIn.kind, key = kind === "getter" ? "get" : kind === "setter" ? "set" : "value";
    var target = !descriptorIn && ctor ? contextIn["static"] ? ctor : ctor.prototype : null;
    var descriptor = descriptorIn || (target ? Object.getOwnPropertyDescriptor(target, contextIn.name) : {});
    var _, done = false;
    for (var i = decorators.length - 1; i >= 0; i--) {
        var context = {};
        for (var p in contextIn) context[p] = p === "access" ? {} : contextIn[p];
        for (var p in contextIn.access) context.access[p] = contextIn.access[p];
        context.addInitializer = function (f) { if (done) throw new TypeError("Cannot add initializers after decoration has completed"); extraInitializers.push(accept(f || null)); };
        var result = (0, decorators[i])(kind === "accessor" ? { get: descriptor.get, set: descriptor.set } : descriptor[key], context);
        if (kind === "accessor") {
            if (result === void 0) continue;
            if (result === null || typeof result !== "object") throw new TypeError("Object expected");
            if (_ = accept(result.get)) descriptor.get = _;
            if (_ = accept(result.set)) descriptor.set = _;
            if (_ = accept(result.init)) initializers.unshift(_);
        }
        else if (_ = accept(result)) {
            if (kind === "field") initializers.unshift(_);
            else descriptor[key] = _;
        }
    }
    if (target) Object.defineProperty(target, contextIn.name, descriptor);
    done = true;
};
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { MAX_SOURCE_BYTES, engineInjectedGlobalFilenames, getDshHomeDir, resolveGlobalInstructionFile, saveGlobalInstructionFile } from './engine/files.js';
/**
 * 指令守卫宿主服务。
 * 注意：signal 必须声明在业务参数之后（网关按方法签名反射，signal 非末位会直接拒绝）。
 */
let InstructionsGuardService = (() => {
    let _classSuper = TypertRemoteService;
    let _instanceExtraInitializers = [];
    let _getGlobalInfo_decorators;
    let _saveGlobalContent_decorators;
    let _switchGlobalFilename_decorators;
    return class InstructionsGuardService extends _classSuper {
        static {
            const _metadata = typeof Symbol === "function" && Symbol.metadata ? Object.create(_classSuper[Symbol.metadata] ?? null) : void 0;
            _getGlobalInfo_decorators = [Remote('getGlobalInfo')];
            _saveGlobalContent_decorators = [Remote('saveGlobalContent')];
            _switchGlobalFilename_decorators = [Remote('switchGlobalFilename')];
            __esDecorate(this, null, _getGlobalInfo_decorators, { kind: "method", name: "getGlobalInfo", static: false, private: false, access: { has: obj => "getGlobalInfo" in obj, get: obj => obj.getGlobalInfo }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _saveGlobalContent_decorators, { kind: "method", name: "saveGlobalContent", static: false, private: false, access: { has: obj => "saveGlobalContent" in obj, get: obj => obj.saveGlobalContent }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _switchGlobalFilename_decorators, { kind: "method", name: "switchGlobalFilename", static: false, private: false, access: { has: obj => "switchGlobalFilename" in obj, get: obj => obj.switchGlobalFilename }, metadata: _metadata }, null, _instanceExtraInitializers);
            if (_metadata) Object.defineProperty(this, Symbol.metadata, { enumerable: true, configurable: true, writable: true, value: _metadata });
        }
        customDshHome = __runInitializers(this, _instanceExtraInitializers);
        /** 全局文件偏好；由 apply 传入，供编辑器侧解析与引擎实际加载保持一致。 */
        getPreference;
        /** 全局层策略；由 apply 传入，判定注入清单时与渲染层同口径。 */
        getGlobalPolicy;
        constructor(ctx, options, getPreference) {
            super(ctx, 'instructionsGuard', { namespace: 'dsh-ctxlift' });
            // ctx.plugin(Service, config) 只把 config 交给构造函数的第二个参数，
            // 第三参恒为 undefined。因此这里同时接受 options 对象与旧的字符串传法，
            // 否则 getPreference 会静默退化成 'auto'，编辑器显示的文件与引擎实际
            // 加载的不一致（偏好 claude 且两份都在时，auto 会选 AGENTS.md）。
            const opts = typeof options === 'string' ? { customDshHome: options, getPreference } : (options ?? {});
            this.customDshHome = opts.customDshHome;
            this.getPreference = opts.getPreference ?? getPreference ?? (() => 'auto');
            this.getGlobalPolicy = opts.getGlobalPolicy ?? (() => undefined);
        }
        /**
         * 读取全局指令文件元数据与内容
         */
        async getGlobalInfo() {
            const dshHome = this.customDshHome ?? getDshHomeDir();
            // 必须使用用户的 globalPreference：硬编码 'auto' 会让编辑器显示的文件
            // 与引擎实际加载的不一致（偏好 claude 但两份都在时，auto 选 AGENTS.md）
            const preference = this.getPreference();
            return {
                ...resolveGlobalInstructionFile(preference, dshHome),
                // S1-2：both 偏好下引擎注入两份，而编辑器一次只能展开一份。
                // 把份数如实报给界面，用户才知道「还有另一份正在生效」。
                // 全局层被禁用时这个清单必须为空（与渲染层同口径）。
                injectedFilenames: engineInjectedGlobalFilenames(preference, dshHome, this.getGlobalPolicy())
            };
        }
        /**
         * 原子保存全局指令文件
         * 先写临时文件再 rename，杜绝写入中途失败留下半截文件
         */
        async saveGlobalContent(payload) {
            if (typeof payload?.content !== 'string') {
                throw new Error('saveGlobalContent requires a string "content" field; refusing to write');
            }
            // RPC 是跨进程 JSON，运行时类型不受 TypeScript 联合类型约束。这里显式拒绝
            // 非法 filename，避免「前端传了小写 claude.md、用户以为改了 CLAUDE.md、
            // 实际覆盖了 AGENTS.md」这类静默误写。领域层（saveGlobalInstructionFile）
            // 对同一白名单做第二道严格校验，同样拒绝而不是兜底。
            if (payload?.filename !== 'AGENTS.md' && payload?.filename !== 'CLAUDE.md') {
                throw new Error('saveGlobalContent requires "filename" to be "AGENTS.md" or "CLAUDE.md"; refusing to write');
            }
            // baseHash 是并发保护开关：非字符串值若被静默忽略，等于悄悄退回无条件覆盖。
            if (payload?.baseHash !== undefined && typeof payload.baseHash !== 'string') {
                throw new Error('saveGlobalContent requires "baseHash" to be a string when provided');
            }
            const dshHome = this.customDshHome ?? getDshHomeDir();
            // 写入上限与读取侧同源（files.ts 的 MAX_SOURCE_BYTES）：超过上限的文件
            // 编辑器根本读不到（界面显示为空），若还允许保存，就会把它静默覆盖成
            // 一小段新内容。超限直接拒绝，让用户去磁盘上编辑。
            if (Buffer.byteLength(payload.content, 'utf-8') > MAX_SOURCE_BYTES) {
                throw new Error(`saveGlobalContent refuses content larger than ${MAX_SOURCE_BYTES} bytes; edit the file on disk instead`);
            }
            // 目标存在但不可读（超限、目录、被占用）：这里保留快速失败提示，但最终保护
            // 在领域层锁内无条件重验，不能把锁外预检当作唯一防线。content 此时可能只是
            // 编辑器里的一份小草稿，写下去就是数据丢失。
            const target = resolveGlobalInstructionFile(payload.filename === 'CLAUDE.md' ? 'claude' : 'agents', dshHome);
            if (target.exists && !target.readable) {
                throw new Error(`saveGlobalContent refuses to overwrite ${target.primaryPath}: the file is not readable by the editor ` +
                    `(larger than ${MAX_SOURCE_BYTES} bytes or unreadable); edit it on disk instead`);
            }
            const saved = await saveGlobalInstructionFile(payload.filename, payload.content, dshHome, {
                baseHash: payload.baseHash
            });
            // 保存尝试（成功/冲突/抛错）后的缓存失效已统一由领域层
            // saveGlobalInstructionFile 的 finally 负责（先清缓存再释放锁）。
            return saved;
        }
        /**
         * 选择要查看/编辑的全局文件名（AGENTS.md <-> CLAUDE.md），并返回该文件的状态与内容。
         * 只读，不落盘：目标文件不存在时 content 为空字符串，由用户在编辑器里写好内容后
         * 调用 saveGlobalContent 自动创建（写入临时文件再 rename，不需要目标预先存在）。
         */
        async switchGlobalFilename(payload) {
            if (!payload || (payload.target !== 'AGENTS.md' && payload.target !== 'CLAUDE.md')) {
                throw new Error('switchGlobalFilename requires a "target" of "AGENTS.md" or "CLAUDE.md"');
            }
            const dshHome = this.customDshHome ?? getDshHomeDir();
            // 展示用偏好仍然由页签决定（编辑器要能独立读写任意一份，这是本插件的卖点）；
            // 但「引擎加载了没有」必须问引擎的真实口径，不能靠页签反推。
            const viewPreference = payload.target === 'CLAUDE.md' ? 'claude' : 'agents';
            const enginePreference = this.getPreference();
            const resolution = resolveGlobalInstructionFile(viewPreference, dshHome);
            const injectedFilenames = engineInjectedGlobalFilenames(enginePreference, dshHome, this.getGlobalPolicy());
            return {
                ok: true,
                ...resolution,
                injectedFilenames,
                activeForEngine: resolution.exists && injectedFilenames.includes(resolution.activeFilename)
            };
        }
    };
})();
export { InstructionsGuardService };
//# sourceMappingURL=remote.js.map