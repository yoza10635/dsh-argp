/** 行组件挂载唯一调用位（幂等；无参、无返回、永不抛）。 */
export declare function armImagePrune(): void;
/** 消费侧读取位（observe 视图构造 + c3/c4 各闸同源）。 */
export declare function isImagePruneArmed(): boolean;
