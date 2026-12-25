// rules.mjs — 兼容门面：规则常量、字典与单字段判定（实现拆在 rule-engine/classify）
export {ROLE_LABELS, CURATED_RULES, buildDictionaryRules} from './rule-engine.mjs';
export {classifyField} from './classify.mjs';
