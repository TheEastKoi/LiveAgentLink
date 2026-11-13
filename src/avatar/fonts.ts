/**
 * 艺术字 / 插件共用的可选字体清单：常规（系统内置）+ 艺术（打包在 public/fonts，均免费商用）。
 * App.vue 的艺术字面板与插件外观编辑器共用这一份。
 */
export interface TextFontOption {
  label: string;
  value: string;
  group: string;
}

export const TEXT_FONTS: TextFontOption[] = [
  { label: "微软雅黑", value: '"Microsoft YaHei", sans-serif', group: "常规" },
  { label: "黑体", value: "SimHei, sans-serif", group: "常规" },
  { label: "宋体", value: "SimSun, serif", group: "常规" },
  { label: "楷体", value: "KaiTi, serif", group: "常规" },
  { label: "仿宋", value: "FangSong, serif", group: "常规" },
  { label: "等线", value: "DengXian, sans-serif", group: "常规" },
  { label: "幼圆", value: "YouYuan, sans-serif", group: "常规" },
  {
    label: "站酷快乐体",
    value: '"ZCOOL KuaiLe", "Microsoft YaHei", sans-serif',
    group: "艺术",
  },
  {
    label: "站酷高端黑",
    value: '"ZCOOL GaoDuanHei", "Microsoft YaHei", sans-serif',
    group: "艺术",
  },
  {
    label: "庞门正道标题体",
    value: '"PangMenZhengDao", "Microsoft YaHei", sans-serif',
    group: "艺术",
  },
  {
    label: "优设标题黑",
    value: '"YouSheBiaoTiHei", "Microsoft YaHei", sans-serif',
    group: "艺术",
  },
  {
    label: "沐瑶软笔手写",
    value: '"MuyaoSoftbrush", "Microsoft YaHei", sans-serif',
    group: "艺术",
  },
  {
    label: "悠然小楷",
    value: '"YouranXiaokai", "Microsoft YaHei", sans-serif',
    group: "艺术",
  },
];
