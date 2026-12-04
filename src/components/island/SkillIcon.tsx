import {
  Braces,
  Brain,
  Code2,
  Eraser,
  FileSpreadsheet,
  FileText,
  Flame,
  Image as ImageIcon,
  ImageDown,
  Languages,
  ListChecks,
  ListTodo,
  Mail,
  ScanText,
  Shield,
  ShieldCheck,
  Sparkles,
  Table,
  Terminal,
  Wand2,
  WandSparkles,
  Zap,
  type LucideProps,
} from 'lucide-react';

export const SKILL_ICON_OPTIONS: Array<{ id: string; label: string }> = [
  { id: 'sparkles', label: '星芒' },
  { id: 'wand-sparkles', label: '魔法' },
  { id: 'scan-text', label: '提字' },
  { id: 'table', label: '表格' },
  { id: 'languages', label: '翻译' },
  { id: 'list-checks', label: '清单' },
  { id: 'code', label: '代码' },
  { id: 'brain', label: '思考' },
  { id: 'flame', label: '爆款' },
  { id: 'shield', label: '守护' },
  { id: 'file-text', label: '文档' },
  { id: 'zap', label: '极速' },
  { id: 'image', label: '视觉' },
  { id: 'mail', label: '邮件' },
  { id: 'terminal', label: '终端' },
];

interface SkillIconProps extends LucideProps {
  name: string;
}

export function SkillIcon({ name, ...props }: SkillIconProps) {
  switch (name.toLowerCase()) {
    case 'sparkles':
      return <Sparkles {...props} />;
    case 'scan-text':
      return <ScanText {...props} />;
    case 'table':
      return <Table {...props} />;
    case 'braces':
      return <Braces {...props} />;
    case 'eraser':
      return <Eraser {...props} />;
    case 'file-spreadsheet':
      return <FileSpreadsheet {...props} />;
    case 'wand-sparkles':
      return <WandSparkles {...props} />;
    case 'wand-2':
    case 'wand':
      return <Wand2 {...props} />;
    case 'languages':
      return <Languages {...props} />;
    case 'list-checks':
      return <ListChecks {...props} />;
    case 'list-todo':
      return <ListTodo {...props} />;
    case 'code':
    case 'code-2':
      return <Code2 {...props} />;
    case 'flame':
      return <Flame {...props} />;
    case 'brain':
      return <Brain {...props} />;
    case 'shield':
      return <Shield {...props} />;
    case 'shield-check':
      return <ShieldCheck {...props} />;
    case 'file-text':
      return <FileText {...props} />;
    case 'image':
      return <ImageIcon {...props} />;
    case 'image-down':
      return <ImageDown {...props} />;
    case 'mail':
      return <Mail {...props} />;
    case 'terminal':
      return <Terminal {...props} />;
    case 'zap':
    default:
      return <Zap {...props} />;
  }
}
