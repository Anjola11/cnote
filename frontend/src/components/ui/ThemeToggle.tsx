import { useTheme } from '../../hooks/useTheme';
import type { Theme } from '../../types';
import './ThemeToggle.css';

interface ThemeToggleProps {
  compact?: boolean;
}

export default function ThemeToggle({ compact = false }: ThemeToggleProps) {
  const { theme, setTheme } = useTheme();

  const getTranslateX = () => {
    if (theme === 'system') return 'calc(100% + 4px)';
    if (theme === 'dark') return 'calc(200% + 8px)';
    return '0%';
  };

  const options: { value: Theme; icon: string; label: string }[] = [
    { value: 'light', icon: 'fa-sun', label: 'Light' },
    { value: 'system', icon: 'fa-desktop', label: 'System' },
    { value: 'dark', icon: 'fa-moon', label: 'Dark' },
  ];

  return (
    <div
      className={`segmented-control ${compact ? 'segmented-control--compact' : ''}`}
      role="radiogroup"
      aria-label="Color theme"
    >
      <div
        className="segmented-control__thumb"
        style={{ transform: `translateX(${getTranslateX()})` }}
        aria-hidden="true"
      />
      {options.map((opt) => {
        const active = theme === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            className={`segmented-control__option ${active ? 'segmented-control__option--active' : ''}`}
            onClick={() => setTheme(opt.value)}
            aria-label={`${opt.label} theme`}
            title={opt.label}
          >
            <i className={`fa-solid ${opt.icon}`} aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}
