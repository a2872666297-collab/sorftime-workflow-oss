# 评审记录目录

- 文件名：`YYYY-MM-DD-<主题>.md`，一个主题一份，不覆盖旧记录；复评追加在同一份的“复核”段。
- 先复制 [`_TEMPLATE.md`](_TEMPLATE.md)，按 [代码评审流程](../代码评审.md) 填写。
- 评审人和复核人都不能是作者；最终结论不是“通过”的记录不能作为合并依据。
- 自检命令：`npm run review:check -- --record=docs/reviews/<记录>.md --files=<改动文件逗号分隔>`（`--files` 必填）。`npm run gate` 会检查所有存档记录，新打回的记录不能被旧通过记录盖过去。
