## 分支管理

本仓库 fork 自开源仓库: <github:lewis-hui1202/WPS-AI>

- main 分支: 本仓库的主分支, 存放本仓库的所有验证 commits.
- upstream 分支: 用于跟随上游主分支的更新.
- 其它分支: fix/xxx, feat/xxx, perf/xxx 等用于存放各个开发, 比较大的修改应当创建一个分支进行开发, 验证无误后合并到 main 分支. 创建分支时如果计划提交PR, 应基于 upstream 分支创建分支, 否则基于 main 分支.

系统已配置好 gh cli, 可用于提交PR、评论 issue 等操作。

## subagent 委托策略

- 需要读 3 个以上文件才能定位的问题，先派 scout，拿摘要和路径，不要自己逐个 read。
- 明确的、范围清晰的代码修改，派 coder 执行。
- 复杂改动完成后派 reviewer 审查。
- 同一个 bug 试过两次仍没头绪，派 debugger 换视角，不要继续猜。
