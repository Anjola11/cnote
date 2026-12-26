import { useState, useRef, useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { authApi, fileApi, getUserErrorMessage } from '../services/api';
import toast from 'react-hot-toast';
import Input from '../components/ui/Input';
import Button from '../components/ui/Button';
import ThemeToggle from '../components/ui/ThemeToggle';
import Navbar from '../components/layout/Navbar';
import DesktopSidebar from '../components/layout/DesktopSidebar';
import './ProfilePage.css';

const MAX_AVATAR_BYTES = 8 * 1024 * 1024;
const DISPLAY_NAME_MAX = 80;
const BIO_MAX = 500;
const DEFAULT_STORAGE_LIMIT_BYTES = 100 * 1024 * 1024;

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, exp);
  const formatted = exp === 0 ? Math.round(value).toString() : value.toFixed(value >= 100 ? 0 : 1);
  return `${formatted} ${units[exp]}`;
}

function getInitials(name: string): string {
  const cleaned = name.trim();
  if (!cleaned) return 'U';
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return cleaned.slice(0, 2).toUpperCase();
}

export default function ProfilePage() {
  const navigate = useNavigate();
  const { user, setUser } = useAuth();

  const [displayName, setDisplayName] = useState(user?.display_name || '');
  const [bio, setBio] = useState(user?.bio || '');
  const [loading, setLoading] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [avatarError, setAvatarError] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [changingPassword, setChangingPassword] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Sync form fields only when switching users or initial load — never wipe dirty edits on avatar upload
  useEffect(() => {
    if (!user) return;
    setDisplayName(user.display_name || '');
    setBio(user.bio || '');
  }, [user?.uid]);

  useEffect(() => {
    setAvatarError(false);
  }, [user?.avatar_url]);

  const handleAvatarClick = () => {
    if (uploadingAvatar) return;
    fileInputRef.current?.click();
  };

  const handleAvatarChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      toast.error('Please select an image file.');
      e.target.value = '';
      return;
    }

    if (file.size > MAX_AVATAR_BYTES) {
      toast.error('Profile picture must be 8MB or smaller.');
      e.target.value = '';
      return;
    }

    setUploadingAvatar(true);
    const toastId = toast.loading('Uploading avatar...');
    try {
      const res = await fileApi.uploadAvatar(file);
      setUser(res.data.user);
      toast.success('Avatar updated!', { id: toastId });
    } catch (err: unknown) {
      toast.error(getUserErrorMessage(err, 'Failed to upload avatar.'), { id: toastId });
    } finally {
      setUploadingAvatar(false);
      e.target.value = '';
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    const trimmedName = displayName.trim();
    const trimmedBio = bio.trim();
    setLoading(true);
    try {
      const res = await authApi.updateProfile({ display_name: trimmedName, bio: trimmedBio });
      setUser(res.data);
      setDisplayName(res.data.display_name || '');
      setBio(res.data.bio || '');
      toast.success('Profile updated successfully!');
    } catch (err: unknown) {
      toast.error(getUserErrorMessage(err, 'Failed to update profile.'));
    } finally {
      setLoading(false);
    }
  };

  const passwordMismatch = confirmPassword.length > 0 && newPassword !== confirmPassword;
  const canSubmitPassword =
    currentPassword.length > 0 &&
    newPassword.length >= 8 &&
    confirmPassword.length >= 8 &&
    newPassword === confirmPassword &&
    !changingPassword;

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 8) {
      toast.error('New password must be at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error('Passwords do not match.');
      return;
    }
    setChangingPassword(true);
    try {
      const res = await authApi.changePassword(currentPassword, newPassword, confirmPassword);
      if (res?.data) {
        setUser(res.data);
      }
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      toast.success('Password updated. Other sessions have been signed out.');
    } catch (err: unknown) {
      toast.error(getUserErrorMessage(err, 'Failed to update password.'));
    } finally {
      setChangingPassword(false);
    }
  };

  if (!user) return null;

  const isDirty =
    displayName.trim() !== (user.display_name || '').trim() ||
    bio.trim() !== (user.bio || '').trim();

  const plan = (user.plan || 'basic').toLowerCase() === 'pro' ? 'pro' : 'basic';
  const usedBytes = Math.max(0, user.storage_used_bytes || 0);
  const limitBytes = user.storage_limit_bytes || DEFAULT_STORAGE_LIMIT_BYTES;
  const usagePercent = Math.min(100, Math.round((usedBytes / limitBytes) * 100));
  const usageLevel = usagePercent >= 95 ? 'danger' : usagePercent >= 80 ? 'warning' : 'normal';
  const displayLabel = user.display_name || user.username || user.email || 'User';

  return (
    <div className="profile-page">
      <Navbar hideOnDesktop />
      <DesktopSidebar />
      <main className="profile-main">
        <div className="mobile-back-container">
          <Button
            variant="ghost"
            size="sm"
            icon="fa-solid fa-arrow-left"
            onClick={() => navigate('/feed')}
          >
            Back
          </Button>
        </div>

        <div className="profile-page__card">
          <div className="profile-page__header">
            <h1 className="profile-page__title">Account Settings</h1>
            <p className="profile-page__sub">Manage your profile and account preferences.</p>
          </div>

          <div className="profile-page__avatar-section">
            <button
              type="button"
              className={`profile-page__avatar-container ${uploadingAvatar ? 'profile-page__avatar-container--uploading' : ''}`}
              onClick={handleAvatarClick}
              aria-label="Change profile picture"
              title="Click to change avatar"
              disabled={uploadingAvatar}
            >
              {user.avatar_url && !avatarError ? (
                <img
                  src={user.avatar_url}
                  alt={displayLabel}
                  onError={() => setAvatarError(true)}
                />
              ) : (
                <span className="profile-page__avatar-fallback" aria-hidden="true">
                  {getInitials(displayLabel)}
                </span>
              )}
              <div className="profile-page__avatar-overlay" aria-hidden="true">
                <i className="fa-solid fa-camera" />
              </div>
              {uploadingAvatar && (
                <div className="profile-page__avatar-loader" aria-hidden="true">
                  <i className="fa-solid fa-circle-notch fa-spin" />
                </div>
              )}
            </button>
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleAvatarChange}
              style={{ display: 'none' }}
              accept="image/*"
            />
            <div className="profile-page__avatar-info">
              <h3>Profile Picture</h3>
              <p>JPG, PNG or WebP. Max 8MB.</p>
              <Button variant="ghost" size="sm" onClick={handleAvatarClick} disabled={uploadingAvatar}>
                Change Picture
              </Button>
            </div>
          </div>

          <form className="profile-page__form" onSubmit={handleSubmit}>
            <div className="profile-page__field-group">
              <label htmlFor="profile-email">Email Address</label>
              <div id="profile-email" className="profile-page__readonly-field" aria-readonly="true">
                <i className="fa-solid fa-envelope" aria-hidden="true" />
                <span>{user.email}</span>
              </div>
            </div>

            <Input
              id="profile-display-name"
              label="Display Name"
              icon="fa-solid fa-user"
              type="text"
              placeholder="How should we call you?"
              value={displayName}
              maxLength={DISPLAY_NAME_MAX}
              onChange={(e) => setDisplayName(e.target.value)}
            />

            <div className="profile-page__field-group">
              <div className="profile-page__label-row">
                <label htmlFor="profile-bio">Bio (Optional)</label>
                <span className={`profile-page__counter ${bio.length >= BIO_MAX ? 'profile-page__counter--limit' : ''}`}>
                  {bio.length}/{BIO_MAX}
                </span>
              </div>
              <textarea
                id="profile-bio"
                className="profile-page__textarea"
                placeholder="A little bit about yourself..."
                value={bio}
                maxLength={BIO_MAX}
                onChange={(e) => setBio(e.target.value)}
                rows={4}
              />
            </div>

            <div className="profile-page__actions">
              <Button
                type="submit"
                variant="primary"
                loading={loading}
                disabled={!isDirty || loading}
                icon="fa-solid fa-check"
              >
                Save Changes
              </Button>
            </div>
          </form>
        </div>

        <div className="profile-page__card profile-page__card--section">
          <div className="profile-page__section-head">
            <div>
              <h2 className="profile-page__section-title">Storage Usage</h2>
              <p className="profile-page__sub">Media uploaded across your notes.</p>
            </div>
            <span className={`profile-page__plan-badge profile-page__plan-badge--${plan}`}>
              {plan === 'pro' ? 'Pro' : 'Basic'}
            </span>
          </div>

          <div className="profile-page__storage-summary">
            <span className="profile-page__storage-values">
              <strong>{formatBytes(usedBytes)}</strong> of {formatBytes(limitBytes)} used
            </span>
            <span className={`profile-page__storage-pct profile-page__storage-pct--${usageLevel}`}>
              {usagePercent}%
            </span>
          </div>

          <div
            className="profile-page__storage-track"
            role="progressbar"
            aria-label="Storage usage"
            aria-valuenow={usagePercent}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className={`profile-page__storage-fill profile-page__storage-fill--${usageLevel}`}
              style={{ width: `${usagePercent}%` }}
            />
          </div>

          {usagePercent >= 80 && (
            <p className="profile-page__storage-hint">
              Running low on space.{' '}
              <Link to="/bin" className="profile-page__storage-link">
                Free up space in Bin
              </Link>
              .
            </p>
          )}
        </div>

        <div className="profile-page__card profile-page__card--section">
          <div className="profile-page__header profile-page__header--compact">
            <h2 className="profile-page__section-title">Security</h2>
            <p className="profile-page__sub">
              Update your password. Other signed-in devices will be logged out.
            </p>
          </div>

          <form className="profile-page__form" onSubmit={handleChangePassword}>
            <Input
              id="current-password"
              label="Current Password"
              icon="fa-solid fa-lock"
              type="password"
              autoComplete="current-password"
              placeholder="Enter current password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
            />

            <Input
              id="new-password"
              label="New Password"
              icon="fa-solid fa-key"
              type="password"
              autoComplete="new-password"
              minLength={8}
              placeholder="At least 8 characters"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />

            <Input
              id="confirm-new-password"
              label="Confirm New Password"
              icon="fa-solid fa-key"
              type="password"
              autoComplete="new-password"
              minLength={8}
              placeholder="Re-enter new password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              error={passwordMismatch ? 'Passwords do not match.' : undefined}
            />

            <div className="profile-page__actions">
              <Button
                type="submit"
                variant="primary"
                loading={changingPassword}
                disabled={!canSubmitPassword}
                icon="fa-solid fa-shield-halved"
              >
                Update Password
              </Button>
            </div>
          </form>
        </div>

        <div className="profile-page__card profile-page__card--section">
          <div className="profile-page__header profile-page__header--compact">
            <h2 className="profile-page__section-title">Preferences</h2>
            <p className="profile-page__sub">Customize your cnote experience.</p>
          </div>

          <div className="profile-page__settings-list">
            <div className="profile-page__setting-row">
              <div className="profile-page__setting-info">
                <label>Theme Preference</label>
              </div>
              <ThemeToggle />
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
