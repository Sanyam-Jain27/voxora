import { type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import { cn } from '../../lib/cn';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'outline';
type Size = 'sm' | 'md' | 'lg';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
  icon?: ReactNode;
}

const variantStyles: Record<Variant, string> = {
  primary:
    'bg-emerald-500 text-zinc-50 font-semibold hover:bg-emerald-400 active:bg-emerald-600 shadow-sm',
  secondary:
    'bg-zinc-800 text-zinc-100 border border-white/[0.1] hover:bg-zinc-700 hover:border-white/[0.16]',
  outline:
    'bg-transparent text-zinc-200 border border-white/[0.14] hover:bg-white/[0.04] hover:border-white/[0.22]',
  ghost: 'bg-transparent text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.05]',
  danger:
    'bg-rose-500/12 text-rose-300 border border-rose-500/25 hover:bg-rose-500/20',
};

const sizeStyles: Record<Size, string> = {
  sm: 'h-8 px-3 text-xs rounded-lg gap-1.5',
  md: 'h-10 px-4 text-sm rounded-xl gap-2',
  lg: 'h-11 px-5 text-sm rounded-xl gap-2',
};

export function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  disabled,
  icon,
  className,
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      disabled={disabled || loading}
      className={cn(
        'inline-flex items-center justify-center transition-colors duration-150 cursor-pointer',
        'disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/50',
        variantStyles[variant],
        sizeStyles[size],
        className
      )}
      {...rest}
    >
      {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : icon}
      {children}
    </button>
  );
}
