import { useState, useRef, useEffect } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { gsap } from 'gsap';
import { useAuth } from '../../context/AuthContext';
import { useNotes, useCreateNote } from '../../hooks/useNotes';
import Logo from '../ui/Logo';
import ThemeToggle from '../ui/ThemeToggle';
import CategorySelectModal from '../ui/CategorySelectModal';
import ConfirmModal from '../ui/ConfirmModal';
import type { Category } from '../../types';
import './Navbar.css';

interface NavbarProps {
  hideOnDesktop?: boolean;
  isEditor?: boolean;
}

export default function Navbar({ hideOnDesktop }: NavbarProps) {
  const { user, logout } = useAuth();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarRendered, setSidebarRendered] = useState(false);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [avatarError, setAvatarError] = useState(false);
  const sidebarRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollLockedRef = useRef(false);
  const navigate = useNavigate();
  const location = useLocation();
  // Only fetch notes when the mobile drawer is actually opened
  const { data: notes, isLoading: notesLoading } = useNotes(undefined, { enabled: sidebarOpen || sidebarRendered });
  const createNote = useCreateNote();
  const [showNewModal, setShowNewModal] = useState(false);

  useEffect(() => {
    setAvatarError(false);
  }, [user?.avatar_url]);

  const handleCreate = (category: Category) => {
    setShowNewModal(false);
    setSidebarOpen(false);
    createNote.mutate(category);
  };

  const getInitials = () => {
    if (user?.display_name) {
      return user.display_name.substring(0, 2).toUpperCase();
    }
    if (user?.email) {
      return user.email.substring(0, 2).toUpperCase();
    }
    return '?';
  };

  const initials = getInitials();

  const acquireScrollLock = () => {
    if (scrollLockedRef.current) return;
    scrollLockedRef.current = true;
    window.__cnoteModalOpenCount = (window.__cnoteModalOpenCount ?? 0) + 1;
    document.body.style.overflow = 'hidden';
  };

  const releaseScrollLock = () => {
    if (!scrollLockedRef.current) return;
    scrollLockedRef.current = false;
    window.__cnoteModalOpenCount = Math.max(0, (window.__cnoteModalOpenCount ?? 1) - 1);
    if (window.__cnoteModalOpenCount === 0) {
      document.body.style.overflow = '';
    }
  };

  useEffect(() => {
    if (sidebarOpen) {
      setSidebarRendered(true);
      acquireScrollLock();
      openTimerRef.current = setTimeout(() => {
        if (overlayRef.current && sidebarRef.current) {
          gsap.fromTo(overlayRef.current, { opacity: 0 }, { opacity: 1, duration: 0.2 });
          gsap.fromTo(sidebarRef.current, { x: '-100%' }, { x: '0%', duration: 0.25, ease: 'power2.out' });
        }
      }, 10);
    } else if (sidebarRendered) {
      releaseScrollLock();
      if (sidebarRef.current && overlayRef.current) {
        gsap.to(overlayRef.current, { opacity: 0, duration: 0.2 });
        gsap.to(sidebarRef.current, {
          x: '-100%',
          duration: 0.2,
          ease: 'power2.in',
          onComplete: () => setSidebarRendered(false),
        });
      } else {
        setSidebarRendered(false);
      }
    }

    return () => {
      if (openTimerRef.current) {
        clearTimeout(openTimerRef.current);
        openTimerRef.current = null;
      }
    };
  }, [sidebarOpen, sidebarRendered]);

  // Close drawer with Escape
  useEffect(() => {
    if (!sidebarOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSidebarOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [sidebarOpen]);

  // Ensure body scroll lock is always released if Navbar unmounts while drawer is open
  useEffect(() => {
    return () => {
      releaseScrollLock();
      if (openTimerRef.current) clearTimeout(openTimerRef.current);
      if (overlayRef.current) gsap.killTweensOf(overlayRef.current);
      if (sidebarRef.current) gsap.killTweensOf(sidebarRef.current);
    };
  }, []);

  const closeSidebar = () => {
    setSidebarOpen(false);
  };

  const performLogout = () => {
    setShowLogoutConfirm(false);
    logout();
    navigate('/');
  };

  const handleLogoutClick = () => {
    closeSidebar();
    if (location.pathname.startsWith('/editor/')) {
      setShowLogoutConfirm(true);
      return;
    }
    performLogout();
  };

  const recentNotes = notes?.slice(0, 8) || [];

  return (
    <>
      <nav className={`navbar ${hideOnDesktop ? 'navbar--hide-desktop' : ''}`}>
        <div className="navbar__inner">
          <Link to="/feed" className="navbar__brand">
            <Logo className="navbar__logo" />
          </Link>

          <button
            type="button"
            className="navbar__hamburger"
            onClick={() => setSidebarOpen(true)}
            aria-label="Open menu"
            aria-expanded={sidebarOpen}
          >
            <i className="fa-solid fa-bars" aria-hidden="true" />
          </button>
        </div>
      </nav>

      {sidebarRendered && (
        <div
          className="sidebar-drawer"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
        >
          <div ref={overlayRef} className="sidebar-drawer__overlay" onClick={closeSidebar} />
          <div ref={sidebarRef} className="sidebar-drawer__content">
            <div className="sidebar-drawer__header">
              <Logo className="sidebar-drawer__logo" />
              <button type="button" className="sidebar-drawer__close" onClick={closeSidebar} aria-label="Close menu">
                <i className="fa-solid fa-xmark" aria-hidden="true" />
              </button>
            </div>

            <div className="sidebar-drawer__new-action">
              <button
                type="button"
                className="sidebar-drawer__new-btn"
                onClick={() => {
                  setSidebarOpen(false);
                  setShowNewModal(true);
                }}
              >
                <i className="fa-solid fa-plus" aria-hidden="true" /> New note
              </button>
            </div>

            <div className="sidebar-drawer__main-nav">
              <Link to="/feed" className={`sidebar-drawer__link ${location.pathname === '/feed' ? 'active' : ''}`} onClick={closeSidebar}>
                <i className="fa-solid fa-house" aria-hidden="true" /> Home
              </Link>
              <Link to="/forms" className={`sidebar-drawer__link ${location.pathname.startsWith('/forms') ? 'active' : ''}`} onClick={closeSidebar}>
                <i className="fa-solid fa-clipboard-list" aria-hidden="true" /> Forms
              </Link>
            </div>

            <div className="sidebar-drawer__history">
              <span className="sidebar-drawer__section-title">Recent notes</span>
              <div className="sidebar-drawer__history-list">
                {notesLoading ? (
                  <p className="sidebar-drawer__history-empty">Loading notes...</p>
                ) : recentNotes.length > 0 ? (
                  recentNotes.map((note) => (
                    <Link
                      key={note.id}
                      to={`/editor/${note.id}`}
                      className={`sidebar-drawer__history-item ${location.pathname === `/editor/${note.id}` ? 'active' : ''}`}
                      onClick={closeSidebar}
                    >
                      <i className="fa-regular fa-file-lines" aria-hidden="true" />
                      <span>{note.title || 'Untitled note'}</span>
                    </Link>
                  ))
                ) : (
                  <p className="sidebar-drawer__history-empty">No recent notes</p>
                )}
              </div>
            </div>

            <nav className="sidebar-drawer__nav">
              <Link to="/profile" className={`sidebar-drawer__link ${location.pathname === '/profile' ? 'active' : ''}`} onClick={closeSidebar}>
                <i className="fa-solid fa-user-gear" aria-hidden="true" /> Profile
              </Link>
              <Link to="/bin" className={`sidebar-drawer__link ${location.pathname === '/bin' ? 'active' : ''}`} onClick={closeSidebar}>
                <i className="fa-solid fa-trash-can" aria-hidden="true" /> Bin
              </Link>
            </nav>

            <div className="sidebar-drawer__footer">
              <div className="sidebar-drawer__theme-row">
                <span className="sidebar-drawer__theme-label">Theme</span>
                <ThemeToggle compact />
              </div>
              <div className="sidebar-drawer__user">
                <div className="sidebar-drawer__avatar-group">
                  <div className="sidebar-drawer__avatar">
                    {user?.avatar_url && !avatarError ? (
                      <img
                        src={user.avatar_url}
                        alt={user.display_name || 'User'}
                        onError={() => setAvatarError(true)}
                      />
                    ) : (
                      <span>{initials}</span>
                    )}
                  </div>
                  <div className="sidebar-drawer__user-info">
                    <strong>{user?.display_name || user?.email.split('@')[0]}</strong>
                    <span>{user?.email}</span>
                  </div>
                </div>
                <button
                  type="button"
                  className="sidebar-drawer__logout-icon"
                  onClick={handleLogoutClick}
                  title="Log out"
                  aria-label="Log out"
                >
                  <i className="fa-solid fa-arrow-right-from-bracket" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <CategorySelectModal
        isOpen={showNewModal}
        onClose={() => setShowNewModal(false)}
        onSelect={handleCreate}
      />

      <ConfirmModal
        isOpen={showLogoutConfirm}
        onClose={() => setShowLogoutConfirm(false)}
        onConfirm={performLogout}
        title="Log out?"
        message="Any unsaved local edits in the editor will be cleared when you sign out."
        confirmText="Log out"
        type="warning"
      />
    </>
  );
}
