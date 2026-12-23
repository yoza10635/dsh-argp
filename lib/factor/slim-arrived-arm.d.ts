/** 行组件挂载唯一调用位（幂等；无参、无返回、永不抛）。 */
export declare function armSlimArrived(): void;
/** arrived 通道消费侧读取位（slim-arrived 计划 + env-world facts + 状态卡同源）。 */
export declare function isSlimArrivedArmed(): boolean;
