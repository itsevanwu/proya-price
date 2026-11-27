"""模拟层：面向未来活动审批。

    scenario.py           待审批方案：放入可比历史窗口模拟，扫描力度，给出外推警告
    forecasting.py        样本外预测：只用训练期拟合的变换和参数
    forecast_reference.py 相似日校准：用训练期相似日期的销量校正预测水平
"""
