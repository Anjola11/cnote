import { useState, useEffect } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useNotes, useCreateNote } from '../../hooks/useNotes';
import Logo from '../ui/Logo';
import Button from '../ui/Button';
import ThemeToggle from '../ui/ThemeToggle';
import CategorySelectModal from '../ui/CategorySelectModal';
import ConfirmModal from '../ui/ConfirmModal';
import type { Category } from '../../types';
import './DesktopSidebar.css';

export default function DesktopSidebar() {
  const { user, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const { data: notes, isLoading: notesLoading } = useNotes();
  const createNote = useCreateNote();
  const [showNewModal, setShowNewModal] = useState(false);
  const [showLogoutConfirm, setShowLogoutConfirm] = useState(false);
  const [avatarError, setAvatarError] = useState(false);

  useEffect(() => {
    setAvatarError(false);
  }, [user?.avatar_url]);

  const getInitials = () => {
    if (user?.display_name) return user.display_name.substring(0, 2).toUpperCase();
    if (user?.email) return user.email.substring(0, 2).toUpperCase();
    return '?';
  };

  const handleCreate = (category: Category) => {
    setShowNewModal(false);
    createNote.mutate(category);
  };

  const performLogout = () => {
    setShowLogoutConfirm(false);
    logout();
    navigate('/');
  };

  const handleLogoutClick = () => {
    if (location.pathname.startsWith('/editor/')) {
      setShowLogoutConfirm(true);
      return;
    }
    performLogout();
  };

  const initials = getInitials();
  const recentNotes = notes?.slice(0, 10) || [];

  return (
    <>
      <aside className="desktop-sidebar">
        <div className="desktop-sidebar__header">
          <Link to="/feed" className="desktop-sidebar__brand" aria-label="Cnote home">
            <Logo className="desktop-sidebar__logo" />
          </Link>
        </div>

        <div className="desktop-sidebar__new-action">
          <Button
            variant="primary"
            className="desktop-sidebar__new-btn"
            icon="fa-solid fa-plus"
            onClick={() => setShowNewModal(true)}
            loading={createNote.isPending}
          >
            New Note
          </Button>
        </div>

        <div className="desktop-sidebar__main-nav">
          <Link to="/feed" className={`desktop-sidebar__link ${location.pathname === '/feed' ? 'active' : ''}`}>
            <i className="fa-solid fa-house" aria-hidden="true" /> Home
          </Link>
          <Link to="/forms" className={`desktop-sidebar__link ${location.pathname.startsWith('/forms') ? 'active' : ''}`}>
            <i className="fa-solid fa-clipboard-list" aria-hidden="true" /> Forms
          </Link>
        </div>

        <div className="desktop-sidebar__scrollable">
          <div className="desktop-sidebar__history">
            <span className="desktop-sidebar__section-title">Recent Notes</span>
            <div className="desktop-sidebar__history-list">
              {notesLoading ? (
                <p className="desktop-sidebar__history-empty">Loading notes...</p>
              ) : recentNotes.length > 0 ? (
                recentNotes.map((note) => (
                  <Link
                    key={note.id}
                    to={`/editor/${note.id}`}
                    className={`desktop-sidebar__history-item ${location.pathname === `/editor/${note.id}` ? 'active' : ''}`}
                  >
                    <i className="fa-regular fa-file-lines" aria-hidden="true" />
                    <span>{note.title || 'Untitled Note'}</span>
                  </Link>
                ))
              ) : (
                <p className="desktop-sidebar__history-empty">No recent notes</p>
              )}
            </div>
          </div>

          <div className="desktop-sidebar__section desktop-sidebar__section--nav">
            <Link to="/profile" className={`desktop-sidebar__link ${location.pathname === '/profile' ? 'active' : ''}`}>
              <i className="fa-solid fa-user-gear" aria-hidden="true" /> Profile
            </Link>
            <Link to="/bin" className={`desktop-sidebar__link ${location.pathname === '/bin' ? 'active' : ''}`}>
              <i className="fa-solid fa-trash-can" aria-hidden="true" /> Bin
            </Link>
          </div>
        </div>

        <div className="desktop-sidebar__footer">
          <div className="desktop-sidebar__theme-row">
            <span className="desktop-sidebar__theme-label">Theme</span>
            <ThemeToggle compact />
          </div>
          <div className="desktop-sidebar__user">
            <div className="desktop-sidebar__avatar-group">
              <div className="desktop-sidebar__avatar">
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
              <div className="desktop-sidebar__user-info">
                <strong>{user?.display_name || user?.email.split('@')[0]}</strong>
                <span>{user?.email}</span>
              </div>
            </div>
            <button
              type="button"
              className="desktop-sidebar__logout-icon"
              onClick={handleLogoutClick}
              title="Log out"
              aria-label="Log out"
            >
              <i className="fa-solid fa-arrow-right-from-bracket" aria-hidden="true" />
            </button>
          </div>
        </div>
      </aside>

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
