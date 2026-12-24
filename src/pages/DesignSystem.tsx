import { useState } from 'react'
import { ArrowRight, Check, Info, Lock, Search } from 'lucide-react'
import {
  Badge,
  Button,
  Card,
  Divider,
  Input,
  Kbd,
  PageHeader,
  Progress,
  SectionHeading,
  Select,
  Slider,
  StatusDot,
  Switch,
  Tabs,
  TerminalWindow,
  Textarea,
} from '../components/ui'

const COLORS: Array<[string, string, string]> = [
  ['primary', '#cc785c', '主按钮 / 强调'],
  ['primary-active', '#a9583e', '按下态'],
  ['primary-disabled', '#e6dfd8', '禁用态'],
  ['ink', '#141413', '主文字'],
  ['body', '#3d3d3a', '正文'],
  ['body-strong', '#252523', '强调段落'],
  ['muted', '#6c6a64', '次级文字'],
  ['muted-soft', '#8e8b82', '说明文字'],
  ['hairline', '#e6dfd8', '1px 描边'],
  ['hairline-soft', '#ebe6df', '同层分隔'],
  ['canvas', '#faf9f5', '页面底色'],
  ['surface-soft', '#f5f0e8', '软分区'],
  ['surface-card', '#efe9de', '内容卡片'],
  ['surface-cream-strong', '#e8e0d2', '强调块'],
  ['surface-dark', '#181715', '暗色表面'],
  ['surface-dark-elevated', '#252320', '暗色卡片'],
  ['surface-dark-soft', '#1f1e1b', '暗色深区'],
  ['on-dark', '#faf9f5', '暗底文字'],
  ['on-dark-soft', '#a09d96', '暗底次文字'],
  ['accent-teal', '#5db8a6', '在线 / 语法'],
  ['accent-amber', '#e8a55a', '提醒 / 语法'],
  ['success', '#5db872', '成功'],
  ['warning', '#d4a017', '警告'],
  ['error', '#c64545', '错误'],
  ['on-primary', '#ffffff', '珊瑚底文字'],
]

const TYPE_ROWS: Array<[string, string, string, string]> = [
  ['display-md', '36 / 400 / -0.5px', '把复杂留给底层，把简单留给桌面。', 'font-display text-[36px] leading-[1.15] tracking-[-0.5px]'],
  ['display-sm', '28 / 400 / -0.3px', '工具，应该是安静的那个。', 'font-display text-[28px] leading-[1.2] tracking-[-0.3px]'],
  ['title-lg', '22 / 500', '核心组件管理', 'text-[22px] leading-[1.3] font-medium'],
  ['title-md', '18 / 500', '活跃下载', 'text-[18px] leading-[1.4] font-medium'],
  ['body-md', '16 / 400 / 1.55', '统一入口、统一外观、统一交互。', 'text-[16px] leading-[1.55]'],
  ['body-sm', '14 / 400 / 1.55', '所有模块共享同一套 Design Token。', 'text-[14px] leading-[1.55]'],
  ['caption', '13 / 500', '最后一次心跳：28 秒前', 'text-[13px] leading-[1.4] font-medium'],
  ['caption-uppercase', '12 / 500 / 1.5px', 'SYSTEM · MONITORING', 'text-[12px] leading-[1.4] font-medium tracking-[1.5px] uppercase'],
  ['code', '14 / 400 / 1.6', 'aria2: 200 OK · 127.0.0.1:6800', 'font-mono text-[14px] leading-[1.6]'],
]

export function DesignSystem() {
  const [tab, setTab] = useState('a')
  const [on, setOn] = useState(true)
  const [sl, setSl] = useState(60)

  return (
    <>
      <PageHeader
        eyebrow="底座与设置 · DESIGN SYSTEM"
        title="设计规范"
        description="本原型的唯一视觉依据是 DESIGN.md。色值、字号、圆角、间距逐条读取；桌面控件与暗色应用态只做同源延展。"
        actions={<Badge tone="coral" uppercase>DESIGN.md · v alpha</Badge>}
      />

      <Card className="mb-6 flex flex-wrap items-center gap-4 px-5 py-4">
        <Info className="h-4 w-4 shrink-0 text-primary" />
        <p className="min-w-0 flex-1 text-[13px] text-body">
          源文件：<span className="font-mono text-[12px] text-ink">C:\Users\LinOcean\Downloads\DESIGN.md</span>
          <span className="mx-2 text-muted-soft">·</span>
          589 行，已逐条解析 colors / typography / rounded / spacing / components。
          <span className="mx-2 text-muted-soft">·</span>
          完整映射见 <span className="font-mono text-[12px] text-ink">docs/DESIGN_COMPLIANCE.md</span>
        </p>
      </Card>

      <SectionHeading title="Colors" description="原文色值；暗色态由 surface-dark 体系同源映射，不新增色相。" />
      <div className="mb-7 grid grid-cols-6 gap-2">
        {COLORS.map(([name, hex, use]) => (
          <div key={name} className="flex items-center gap-2.5 rounded-md border border-hairline-soft bg-canvas p-2.5">
            <span className="h-9 w-9 shrink-0 rounded-md border border-hairline" style={{ backgroundColor: hex }} />
            <span className="min-w-0">
              <span className="block truncate font-mono text-[11px] text-ink">{name}</span>
              <span className="block font-mono text-[10px] text-muted">{hex} · {use}</span>
            </span>
          </div>
        ))}
      </div>

      <SectionHeading title="Typography" description="display 衬线用 Cormorant Garamond 500（原文 Note 指定替代），正文 Inter，代码 JetBrains Mono。" />
      <Card className="mb-7 overflow-hidden">
        {TYPE_ROWS.map(([name, meta, sample, cls]) => (
          <div key={name} className="grid grid-cols-[150px_150px_1fr] items-center gap-4 border-b border-hairline-soft px-5 py-3 last:border-b-0">
            <span className="font-mono text-[12px] text-ink">{name}</span>
            <span className="font-mono text-[11px] text-muted">{meta}</span>
            <span className={`${cls} truncate text-ink`}>{sample}</span>
          </div>
        ))}
      </Card>

      <SectionHeading title="Radius · Spacing" description="圆角分级：4 / 6 / 8 / 12 / 16 / pill；间距基准 4px，卡片内边距 24–32。" />
      <div className="mb-7 flex flex-wrap items-end gap-5">
        {[['xs', '4px'], ['sm', '6px'], ['md', '8px'], ['lg', '12px'], ['xl', '16px']].map(([name, size]) => (
          <div key={name} className="text-center">
            <div className="flex h-16 w-16 items-center justify-center border border-hairline bg-surface-card font-mono text-[11px] text-muted" style={{ borderRadius: size }}>{size}</div>
            <div className="mt-1 font-mono text-[11px] text-muted">{name}</div>
          </div>
        ))}
        <div className="flex items-center gap-1.5"><StatusDot color="teal" /> <span className="text-[12px] text-muted">pill / full = 9999px</span></div>
      </div>

      <SectionHeading title="Components" description="按钮、标签、输入、Tab、Toggle、Slider、Progress 的默认与选中态。" />
      <div className="mb-7 grid grid-cols-2 gap-4">
        <Card className="p-5">
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary">主按钮</Button>
            <Button variant="secondary">次按钮</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="primary" disabled>禁用态</Button>
            <Button variant="link">文字链接 <ArrowRight className="h-3.5 w-3.5" /></Button>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Badge>badge-pill</Badge>
            <Badge tone="coral" uppercase>NEW</Badge>
            <Badge tone="success" dot>正常</Badge>
            <Badge tone="warning" dot>需留意</Badge>
            <Badge tone="error" dot>失败</Badge>
            <Badge tone="teal" dot>在线</Badge>
            <Badge tone="outline">outline</Badge>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Switch checked={on} onChange={setOn} label="示例开关" />
            <span className="text-[13px] text-muted">{on ? '开' : '关'}</span>
            <div className="w-44"><Slider value={sl} onChange={setSl} label="示例滑杆" showValue /></div>
            <Kbd>Ctrl K</Kbd>
          </div>
          <div className="mt-4 flex items-center gap-3">
            <Progress value={62} className="flex-1" />
            <Progress value={80} tone="success" className="w-24" />
          </div>
        </Card>
        <Card className="p-5">
          <div className="flex flex-wrap items-center gap-2">
            <Input placeholder="text-input · 输入…" className="w-48" />
            <Select defaultValue="a" className="w-36"><option value="a">心跳间隔 30s</option><option value="b">心跳间隔 60s</option></Select>
            <Button variant="primary" size="sm"><Check className="h-3.5 w-3.5" />确定</Button>
            <Button variant="secondary" size="sm"><Search className="h-3.5 w-3.5" />搜索</Button>
          </div>
          <div className="mt-3"><Textarea placeholder="textarea …" className="h-20 min-h-0" /></div>
          <div className="mt-3 flex items-center gap-3">
            <Tabs items={[{ id: 'a', label: '规则', count: 12 }, { id: 'b', label: '全局' }, { id: 'c', label: '直连' }]} value={tab} onChange={setTab} />
            <span className="ml-auto flex items-center gap-1 text-[12px] text-muted"><Lock className="h-3 w-3" /> DPAPI 已加密</span>
          </div>
        </Card>
      </div>

      <SectionHeading title="Dark surface" description="code-window-card：全站终端与暗色展示块统一使用 surface-dark。" />
      <TerminalWindow title="useful-tool.log · 示例终端">
        <div className="space-y-1 text-[12.5px]">
          <div><span className="text-on-dark-soft">14:32:08</span> <span className="text-accent-teal">INFO</span> <span className="text-on-dark-soft">campus</span> <span className="text-on-dark">心跳 204 OK · 28 ms</span></div>
          <div><span className="text-on-dark-soft">14:32:10</span> <span className="text-accent-amber">WARN</span> <span className="text-on-dark-soft">proxy</span> <span className="text-on-dark">节点延迟偏高 · 已自动切换</span></div>
          <div><span className="text-on-dark-soft">14:32:14</span> <span className="text-accent-teal">INFO</span> <span className="text-on-dark-soft">download</span> <span className="text-on-dark">aria2 任务 3 个 · 12.4 MB/s</span></div>
        </div>
      </TerminalWindow>
      <Divider className="my-5" />
      <p className="text-[12px] text-muted-soft">DESIGN.md 的 Known Gaps：Copernicus / StyreneB 是授权字体，按原文 Note 使用开源替代；动画时长未定义，本原型统一 150–200ms。</p>
    </>
  )
}
