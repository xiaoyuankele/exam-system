# V2 · 山水、花鸟与活字

2026-12-16 · [页面方案](../versions/song-v2.md) · [项目素材](../originals/song-v2.md)

## 图像与构图参考

- [故宫博物院《王希孟千里江山图卷》](https://www.dpm.org.cn/collection/paint/228354.html)及[故宫名画记《青绿意趣》](https://minghuaji.dpm.org.cn/specialTopic/detail/2)。重点观察青绿矿物设色与大片水面的相互衬托。V2 在画中保留这份色彩，导航和正文分别收为深黛和墨色。
- [国家文化记忆库《宋人竹树驯雀》](https://tcmb.culture.tw/zh-tw/detail?id=20190628000002&indexCode=BOCH_CountryCulture_61)和[故宫博物院《梅竹双雀图页》](https://www.dpm.org.cn/Uploads/File/2023/01/03/u63b3a192d3438.pdf#page=2)。参考枝叶疏密与小鸟的尺度关系，用在课程等页首的余白里。

上述馆藏仅作研究，仓库中不收录馆藏图或作品截图。此前提到的[《雾山五行》](wushan.md)继续作为气氛参考。五份新增绘画与纹理均独立生成。

## 代码与字形复用

| 资源 | 用途与决定 |
| --- | --- |
| [Lucide](https://github.com/lucide-icons/lucide/blob/main/LICENSE) | 继续使用已安装的 React 线性图标库和现有图标语义，沿用其许可。 |
| [Ma Shan Zheng](https://github.com/google/fonts/tree/main/ofl/mashanzheng) | 取短题签所需的固定字形。保留更适合长文和生僻字的系统正文栈。 |
| [Bodoni Moda](https://github.com/google/fonts/tree/main/ofl/bodonimoda) | 取一档衬线数字，用于时钟和日历。调整时保持 0、1、8 等数字的占宽一致。 |
| [Source Han Serif](https://github.com/adobe-fonts/source-han-serif/blob/master/LICENSE.txt)、[霞鹜文楷](https://github.com/lxgw/LxgwWenKai/blob/main/OFL.txt) | 评估过整套中文字体的体积、覆盖率与授权。只为固定短字另附小型字库，动态内容回退到系统宋体、黑体。 |

两款实际引入的字体均采用 SIL Open Font License 1.1，子集重命名并内嵌完整许可，项目内另附各自声明。字体、图片全部由本机服务提供。
