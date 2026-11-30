"""珀莱雅促销增量测算（promo）。

用历史数据估计需求对优惠活动的响应，为待审批活动提供增量件数、增量利润和盈利概率。

模块按流程划分，下游只依赖上游：

    promo.config / promo.runtime   设置：全部可调参数、运行资源
    promo.data                     数据：MaxCompute 取数、读入、订单到“单品×日”面板、数据检查
    promo.model                    模型：特征（优惠力度等）、Meridian 贝叶斯分层模型、后验运算
    promo.analysis                 分析：逐活动增量与利润、销量分解、回测、报告
    promo.simulate                 模拟：待审批方案模拟、力度扫描、样本外预测
    promo.pipeline                 主流程：数据 → 特征 → 建模 → 分析 → 方案模拟 → 报告
"""
