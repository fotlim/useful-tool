import { FolderOpen, FolderSearch } from 'lucide-react'
import { bridge } from '../lib/bridge'
import { useApp } from '../lib/app-context'
import { Button, Input, cn } from './ui'

/** 目录输入 + 系统目录选择 + 打开所在目录（Phase 1.5 统一路径控件）。 */
export function PathField({
  value,
  onChange,
  testId,
  placeholder,
  className,
  inputClassName,
  openLabel = '打开所在目录',
  pickLabel = '选择目录',
}: {
  value: string
  onChange: (value: string) => void
  testId?: string
  placeholder?: string
  className?: string
  inputClassName?: string
  openLabel?: string
  pickLabel?: string
}) {
  const { toast } = useApp()

  const pick = async () => {
    try {
      const picked = await bridge.app.pickDirectory(value || undefined)
      if (picked) {
        onChange(picked)
        toast(`已选择目录：${picked}`, 'success')
      }
    } catch (error) {
      toast(`无法打开系统目录选择：${String(error)}`, 'error')
    }
  }

  const open = async () => {
    try {
      await bridge.app.openPath(value)
      toast(`已打开所在目录：${value || '(空)'}`, 'info')
    } catch (error) {
      toast(`无法打开目录：${String(error)}`, 'error')
    }
  }

  return (
    <div className={cn('flex min-w-0 items-center gap-2', className)}>
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        data-testid={testId}
        className={cn('min-w-0 flex-1 font-mono text-[13px]', inputClassName)}
      />
      <Button variant="secondary" size="md" className="shrink-0 px-3" onClick={() => void pick()} data-testid={testId ? `${testId}-browse` : undefined}>
        <FolderSearch className="h-4 w-4" />
        {pickLabel}
      </Button>
      <Button variant="secondary" size="md" className="shrink-0 px-3" onClick={() => void open()} data-testid={testId ? `${testId}-open` : undefined}>
        <FolderOpen className="h-4 w-4" />
        {openLabel}
      </Button>
    </div>
  )
}
