/**
 * ARGP settings card: client-side staged form over the `dsh-argp` settings
 * namespace, plus the locale bundles the card renders.
 *
 * This is a self-contained port of the host `ui-settings-plugins` card model
 * (card-form.ts + bash-card-controller.ts). The host primitives
 * (`@deepseek-ai/dsh-client-store`, `@deepseek-ai/dsh-client-ui-settings`,
 * `@deepseek-ai/dsh-client-ui-slots`, the card CSS modules) are NOT installed
 * in this package, so we reimplement the small slice we need: a minimal
 * snapshot store, a structural settings-scope interface, and a `CardForm`
 * that stages edits and writes them on save. Only `react` is externalized at
 * bundle time (the web shell preloads it).
 *
 * The form publishes through a snapshot store because slot components read
 * through a snapshot selector, while both the scope and the local drafts
 * change underneath; every projection is rebuilt from the two together.
 */
/** Settings namespace this card owns (must equal the server-registered one). */
export const ARG_SETTINGS_KEY = 'dsh-argp';
/** English copy. */
export const en = {
    argpTitle: 'ARGP context compaction',
    argpDescription: 'Automatically trims a long conversation to free up room. Changes apply live, no restart.',
    compactionThreshold: 'Compaction threshold (default)',
    compactionThresholdHint: 'Default fraction of the effective window (0–1) at which context is compacted before sending when no per-model rule matches. 0 or blank = default egress line',
    compactionThresholdByModel: 'Per-model thresholds',
    compactionThresholdByModelHint: 'Override the threshold per model (priority: exact provider/model > specific wildcard like provider/family-* or family-* > provider/* > default above). 0 uses the default egress line without falling back to the global threshold',
    modelRulePattern: 'Model pattern',
    modelRulePatternPlaceholder: 'provider/model, provider/*, or model-*',
    modelRuleThreshold: 'Threshold',
    addModelRule: '+ Add rule',
    removeModelRule: 'Remove',
    invalidModelRules: 'Each rule needs a unique non-empty pattern and a threshold between 0 and 1.',
    overridden: 'Changed',
    reset: 'Reset to default',
    readOnly: 'This deployment stores settings read-only.',
    expand: 'Show settings',
    collapse: 'Hide settings',
    save: 'Save',
    saving: 'Saving…',
    discard: 'Discard',
    unsaved: 'Unsaved',
    saveFailed: 'These values were not accepted; they were left for you to correct.',
    invalidNumber: 'Enter a number between 0 and 1, or leave blank to turn the threshold off.',
};
/** Simplified Chinese copy. */
export const zh = {
    argpTitle: 'ARGP 上下文压缩',
    argpDescription: '对话太长时自动精简，腾出空间继续聊。改动立即生效，无需重启。',
    compactionThreshold: '压缩阈值（默认）',
    compactionThresholdHint: '未命中按模型规则时使用的全局默认比例（0–1）：上下文达到该比例先压缩再发送。0 或留空 = 走默认出口线',
    compactionThresholdByModel: '按模型压缩阈值',
    compactionThresholdByModelHint: '按模型覆盖压缩比例（优先级：精确 provider/model > 更具体的通配如 provider/family-* 或 family-* > provider/* > 上方全局默认）。填 0 表示该模型走默认出口线、不回退全局值',
    modelRulePattern: '模型匹配',
    modelRulePatternPlaceholder: 'provider/model、provider/* 或 model-*',
    modelRuleThreshold: '阈值',
    addModelRule: '+ 添加规则',
    removeModelRule: '删除',
    invalidModelRules: '每条规则需填写不重复的非空匹配模式，以及 0–1 之间的阈值。',
    overridden: '已修改',
    reset: '恢复默认',
    readOnly: '本部署的设置为只读。',
    expand: '展开设置',
    collapse: '收起设置',
    save: '保存',
    saving: '保存中…',
    discard: '放弃修改',
    unsaved: '未保存',
    saveFailed: '这些值没有被接受，已保留供你修改。',
    invalidNumber: '请填 0–1 之间的数字；留空表示关闭压缩阈值。',
};
/** Create a snapshot store seeded with `initial`. */
export function createSnapshotStore(initial) {
    let current = initial;
    const listeners = new Set();
    return {
        getSnapshot: () => current,
        set: (next) => {
            current = next;
            for (const listener of listeners)
                listener();
        },
        subscribe: (listener) => {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
    };
}
/**
 * A number field with optional range/integer constraints. Empty clears;
 * non-finite, out-of-range, or non-integer text is invalid (blocks the save,
 * never silently stored).
 */
export function numberField(field, spec) {
    return {
        field,
        format: value => (typeof value === 'number' ? String(value) : ''),
        parse: (text) => {
            const trimmed = text.trim();
            if (trimmed === '')
                return { kind: 'clear' };
            const parsed = Number(trimmed);
            if (!Number.isFinite(parsed))
                return undefined;
            if (spec !== undefined) {
                if (spec.integer === true && !Number.isInteger(parsed))
                    return undefined;
                if (spec.min !== undefined && parsed < spec.min)
                    return undefined;
                if (spec.max !== undefined && parsed > spec.max)
                    return undefined;
            }
            return { kind: 'set', value: parsed };
        },
    };
}
/**
 * A text field with an optional enum constraint (generic card-form primitive;
 * the roster has no enum row since 2.0, tests keep the shape under lock).
 * Empty clears; a value outside the enum is invalid (never silently stored).
 */
export function textField(field, spec) {
    return {
        field,
        format: value => (typeof value === 'string' ? value : ''),
        parse: (text) => {
            const trimmed = text.trim();
            if (trimmed === '')
                return { kind: 'clear' };
            if (spec?.enum !== undefined && !spec.enum.includes(trimmed))
                return undefined;
            return { kind: 'set', value: trimmed };
        },
    };
}
/** Convert a stored `Record<string, number>` into editable draft rows. */
export function rowsFromThresholdMap(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value))
        return [];
    const rows = [];
    for (const [pattern, threshold] of Object.entries(value)) {
        rows.push({
            pattern,
            threshold: typeof threshold === 'number' && Number.isFinite(threshold) ? String(threshold) : '',
        });
    }
    return rows;
}
/** Serialize draft rows into a canonical string stored in `CardForm`. */
export function serializeModelRows(rows) {
    return JSON.stringify(rows.map(r => [r.pattern, r.threshold]));
}
/** Deserialize draft rows from `CardForm` text; returns undefined on malformed input. */
export function deserializeModelRows(text) {
    if (text.trim() === '')
        return [];
    try {
        const parsed = JSON.parse(text);
        if (!Array.isArray(parsed))
            return undefined;
        const rows = [];
        for (const item of parsed) {
            if (!Array.isArray(item) || item.length !== 2 || typeof item[0] !== 'string' || typeof item[1] !== 'string') {
                return undefined;
            }
            rows.push({ pattern: item[0], threshold: item[1] });
        }
        return rows;
    }
    catch {
        return undefined;
    }
}
/** Validate per-model rule rows (non-empty unique pattern + finite threshold in [0, 1]). */
export function validateModelRows(rows) {
    const counts = new Map();
    for (const row of rows) {
        const norm = row.pattern.trim().toLowerCase();
        if (norm !== '')
            counts.set(norm, (counts.get(norm) ?? 0) + 1);
    }
    let valid = true;
    const value = {};
    const validated = [];
    for (const row of rows) {
        const trimmedPattern = row.pattern.trim();
        const norm = trimmedPattern.toLowerCase();
        const patternInvalid = trimmedPattern === '' || (counts.get(norm) ?? 0) > 1;
        const trimmedThreshold = row.threshold.trim();
        const num = trimmedThreshold === '' ? Number.NaN : Number(trimmedThreshold);
        const thresholdInvalid = !Number.isFinite(num) || num < 0 || num > 1;
        if (patternInvalid || thresholdInvalid) {
            valid = false;
        }
        else {
            value[trimmedPattern] = num;
        }
        validated.push({
            pattern: row.pattern,
            threshold: row.threshold,
            patternInvalid,
            thresholdInvalid,
        });
    }
    return { rows: validated, valid, value };
}
/**
 * A per-model threshold map field (`Record<string, number>`, each value in [0, 1]).
 * Invalid rows (empty/duplicate pattern or out-of-range threshold) block saving.
 */
export function thresholdMapField(field) {
    return {
        field,
        format: value => serializeModelRows(rowsFromThresholdMap(value)),
        parse: (text) => {
            const rows = deserializeModelRows(text);
            if (rows === undefined)
                return undefined;
            const checked = validateModelRows(rows);
            if (!checked.valid)
                return undefined;
            return { kind: 'set', value: checked.value };
        },
    };
}
/** Structural equality for primitive and shallow plain-object settings values. */
function valuesEqual(a, b) {
    if (Object.is(a, b))
        return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object')
        return false;
    if (Array.isArray(a) || Array.isArray(b))
        return false;
    const aRec = a;
    const bRec = b;
    const aKeys = Object.keys(aRec);
    const bKeys = Object.keys(bRec);
    if (aKeys.length !== bKeys.length)
        return false;
    for (const k of aKeys) {
        if (!Object.hasOwn(bRec, k) || !Object.is(aRec[k], bRec[k]))
            return false;
    }
    return true;
}
/** Stages one card's edits over one settings namespace and writes them on save. */
export class CardForm {
    scope;
    specs;
    staged = new Map();
    listeners = new Set();
    saving = false;
    failed = false;
    constructor(scope, specs) {
        // Explicit field (not a parameter property): the client bundle is also
        // evaluated by Node's strip-only TS loader in tests, which rejects
        // parameter properties.
        this.scope = scope;
        this.specs = new Map(specs.map(spec => [spec.field, spec]));
        scope.subscribe(() => { this.publish(); });
    }
    /** Publish a projection rebuilt whenever the scope or a draft changes. */
    bind(project) {
        const store = createSnapshotStore(project());
        this.listeners.add(() => { store.set(project()); });
        return store;
    }
    /** Read the card-level state: what the Host serves, and what a save would do. */
    shell() {
        const snapshot = this.scope.getSnapshot();
        const plan = this.plan();
        return {
            available: snapshot.status === 'ready',
            writable: snapshot.writable,
            dirty: plan.length > 0,
            invalid: plan.some(item => item.run === undefined),
            saving: this.saving,
            failed: this.failed,
        };
    }
    /** Read one control's state. */
    field(field) {
        const staged = this.staged.get(field);
        const spec = this.spec(field);
        if (staged === undefined) {
            return {
                text: spec.format(this.sectionValue(field)),
                overridden: this.stored(field),
                invalid: false,
            };
        }
        const write = staged.clear ? { kind: 'clear' } : spec.parse(staged.text);
        return {
            text: staged.text,
            overridden: write?.kind === 'set',
            invalid: write === undefined,
        };
    }
    /** Build the edit/reset/save/discard actions bound to this form. */
    actions() {
        return {
            edit: (field, text) => { this.stage(field, { text, clear: false }); },
            resetField: (field) => {
                this.stage(field, { text: this.spec(field).format(this.baseValue(field)), clear: true });
            },
            save: () => { void this.save(); },
            discard: () => {
                if (this.staged.size === 0 && !this.failed)
                    return;
                this.staged.clear();
                this.failed = false;
                this.publish();
            },
        };
    }
    /** Write every staged edit, then re-seed from what the Host accepted. */
    async save() {
        const plan = this.plan();
        const writes = plan.flatMap(item => (item.run === undefined ? [] : [item.run]));
        if (plan.length === 0 || this.saving || writes.length !== plan.length)
            return;
        this.saving = true;
        this.failed = false;
        this.publish();
        let landed = true;
        try {
            for (const write of writes)
                landed = (await write()) && landed;
        }
        catch (error) {
            // A host `set`/`unset` rejection (network, permission, validation) must not
            // wedge the card on "Saving…" or leak an unhandled rejection: swallow it,
            // mark the save failed, and let the finally block re-publish the shell.
            landed = false;
            console.warn('[dsh-argp] settings save failed:', error);
        }
        finally {
            if (landed)
                this.staged.clear();
            this.saving = false;
            this.failed = !landed;
            this.publish();
        }
    }
    /** Every staged edit a save would write. */
    plan() {
        const plan = [];
        for (const [field, staged] of this.staged) {
            const spec = this.spec(field);
            if (staged.clear) {
                if (this.stored(field))
                    plan.push({ field, run: () => this.clear(field) });
                continue;
            }
            if (staged.text === spec.format(this.sectionValue(field)))
                continue;
            const write = spec.parse(staged.text);
            if (write === undefined)
                plan.push({ field, run: undefined });
            else if (write.kind === 'clear')
                plan.push({ field, run: () => this.clear(field) });
            else
                plan.push({ field, run: () => this.store(field, write.value) });
        }
        return plan;
    }
    async clear(field) {
        await this.scope.unset(field);
        return this.settle(() => !this.stored(field));
    }
    async store(field, value) {
        await this.scope.set(field, value);
        return this.settle(() => valuesEqual(this.userLayer()?.[field], value));
    }
    /**
     * 批次 3-2（beta.1）：`set`/`unset` 的 Promise 只保证写入落盘，**不保证**快照已随之
     * 刷新（宿主快照经事件总线异步重发布）。旧实现写后立即读快照校验，读到陈旧 user 层
     * ⇒ 每次保存/恢复默认都被误判失败（"restore-default 恒失败"）。改为等待快照收敛：
     * 60ms 轮询（订阅监听会重发布表单，轮询只读快照），1.5s 超时按当时快照判——真实
     * 被宿主拒绝的写入仍会如期显示失败。
     */
    settle(pred, timeoutMs = 1500) {
        return new Promise(resolve => {
            const start = Date.now();
            const check = () => {
                if (pred()) {
                    resolve(true);
                    return;
                }
                if (Date.now() - start >= timeoutMs) {
                    resolve(false);
                    return;
                }
                setTimeout(check, 60);
            };
            check();
        });
    }
    stage(field, edit) {
        this.staged.set(field, edit);
        this.failed = false;
        this.publish();
    }
    spec(field) {
        const spec = this.specs.get(field);
        if (spec === undefined)
            throw new Error(`ARGP config card has no field ${field}`);
        return spec;
    }
    sectionValue(field) {
        return this.scope.getSnapshot().value?.[field];
    }
    baseValue(field) {
        return this.scope.getSnapshot().base?.[field];
    }
    userLayer() {
        return this.scope.getSnapshot().user;
    }
    stored(field) {
        const user = this.userLayer();
        return user !== undefined && Object.hasOwn(user, field);
    }
    publish() {
        for (const listener of this.listeners)
            listener();
    }
}
/** Bridges the `dsh-argp` scope onto the ARGP card's staged form. */
export class ArgpConfigController {
    scope;
    form;
    store;
    /** @param scope - the bound settings scope for the `dsh-argp` namespace. */
    constructor(scope) {
        this.scope = scope;
        // Bounds mirror `ArgpEngine.Config` (the host-validated source; the client
        // must reject out-of-spec drafts before they are staged, since a rejected host
        // write would surface as an opaque save failure).
        this.form = new CardForm(scope, [
            numberField('compactionThreshold', { min: 0, max: 1 }),
            thresholdMapField('compactionThresholdByModel'),
        ]);
        this.store = this.form.bind(() => this.projection());
    }
    currentModelRows() {
        const field = this.form.field('compactionThresholdByModel');
        return deserializeModelRows(field.text) ?? [];
    }
    commitModelRows(nextRows) {
        const actions = this.form.actions();
        if (nextRows.length === 0) {
            const baseVal = this.scope.getSnapshot().base?.['compactionThresholdByModel'];
            if (rowsFromThresholdMap(baseVal).length === 0) {
                actions.resetField('compactionThresholdByModel');
                return;
            }
        }
        actions.edit('compactionThresholdByModel', serializeModelRows(nextRows));
    }
    projection() {
        const mapField = this.form.field('compactionThresholdByModel');
        const rawRows = deserializeModelRows(mapField.text) ?? [];
        const checked = validateModelRows(rawRows);
        return {
            ...this.form.shell(),
            compactionThreshold: this.form.field('compactionThreshold'),
            compactionThresholdByModel: {
                rows: checked.rows,
                overridden: mapField.overridden,
                invalid: mapField.invalid || !checked.valid,
            },
        };
    }
    /** Build the face the card's slot registration injects. */
    inject() {
        return {
            hooks: { argpConfig: this.store },
            ...this.form.actions(),
            addModelRule: () => {
                const rows = this.currentModelRows();
                this.commitModelRows([...rows, { pattern: '', threshold: '' }]);
            },
            editModelRule: (index, patch) => {
                const rows = this.currentModelRows();
                if (index < 0 || index >= rows.length)
                    return;
                const next = rows.map((row, i) => (i === index ? { ...row, ...patch } : row));
                this.commitModelRows(next);
            },
            removeModelRule: (index) => {
                const rows = this.currentModelRows();
                if (index < 0 || index >= rows.length)
                    return;
                const next = rows.filter((_, i) => i !== index);
                this.commitModelRows(next);
            },
        };
    }
}
