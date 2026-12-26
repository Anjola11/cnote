import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useTheme } from '../../hooks/useTheme';
import Logo from '../ui/Logo';
import Button from '../ui/Button';
import './Navbar.css';

export default function PublicNavbar() {
  const { user } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const handleScroll = () => {
      setScrolled(window.scrollY > 50);
    };
    window.addEventListener('scroll', handleScroll);
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  const themeIcon = theme === 'dark' ? 'fa-moon' : theme === 'light' ? 'fa-sun' : 'fa-desktop';
  const themeLabel = theme === 'dark' ? 'Dark' : theme === 'light' ? 'Light' : 'System';

  return (
    <nav className={`navbar navbar--public ${scrolled ? 'navbar--scrolled' : 'navbar--transparent'}`}>
      <div className="navbar__inner">
        <Link to="/" className="navbar__brand">
          <Logo className="navbar__logo" />
        </Link>

        <div className="navbar__actions">
          <button
            type="button"
            className="navbar__theme-btn"
            onClick={toggleTheme}
            aria-label={`Theme: ${themeLabel}. Click to switch.`}
            title={`Theme: ${themeLabel}`}
          >
            <i className={`fa-solid ${themeIcon}`} aria-hidden="true" />
          </button>

          {user ? (
            <Link to="/feed">
              <Button variant="primary" size="sm" icon="fa-solid fa-house">
                Dashboard
              </Button>
            </Link>
          ) : (
            <div className="navbar__guest-actions">
              <Link to="/login">
                <Button variant="ghost" size="sm">Log in</Button>
              </Link>
              <Link to="/signup">
                <Button variant="primary" size="sm">Get Started</Button>
              </Link>
            </div>
          )}
        </div>
      </div>
    </nav>
  );
}
