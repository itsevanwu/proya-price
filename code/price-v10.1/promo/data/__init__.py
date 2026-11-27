"""数据层：把源表变成模型可用的“单品×日”汇总。

    fetch/        在 MaxCompute 上用 SQL 完成订单级预处理，只把汇总结果拉回本地
    agg.py        读入 fetch 的汇总结果，组装成预处理结果
    io_loaders.py 读入明细文件（CSV / Excel / SQL），统一字段名和类型
    preprocess.py 明细模式下的订单预处理；长尾分层；排期和达播活动的展开
    checks.py     数据检查：每一项都要给出“数值、状态、说明”
    synth.py      带真值的合成数据，用来验证整条流程
"""
