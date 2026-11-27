"""模型层：特征构造和贝叶斯分层需求模型。

    promo_math.py  优惠派生变量（活动前观望、活动后回落、同品类蚕食）的唯一定义
    features.py    建模单元×日面板：常态价基准、超额力度、控制变量、广告
    fit.py         组装 Meridian 输入、先验、采样、收敛与共线性诊断
    posterior.py   分批后验运算：预测分布、以观测销量为锚的分解
    accelerator.py 反事实的快速计算（与官方 Analyzer 对账后才启用）
"""
