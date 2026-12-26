import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import toast from 'react-hot-toast';
import { authApi, getUserErrorMessage } from '../services/api';
import Input from '../components/ui/Input';
import Button from '../components/ui/Button';
import Logo from '../components/ui/Logo';
import './ForgotPasswordPage.css';

type Step = 'email' | 'otp' | 'reset';

const OTP_LENGTH = 6;
const STRENGTH_LABELS = ['', 'Weak', 'Fair', 'Good', 'Strong'];
const STRENGTH_COLORS = ['', '#dc2626', '#d97706', '#ca8a04', 'var(--success)'];

function getPasswordStrength(pw: string): number {
  let score = 0;
  if (pw.length >= 8) score += 1;
  if (/[A-Z]/.test(pw)) score += 1;
  if (/[0-9]/.test(pw)) score += 1;
  if (/[^A-Za-z0-9]/.test(pw)) score += 1;
  return score;
}

export default function ForgotPasswordPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const initialEmail = (location.state as { email?: string } | null)?.email || '';

  const [step, setStep] = useState<Step>('email');
  const [email, setEmail] = useState(initialEmail);
  const [otp, setOtp] = useState<string[]>(Array(OTP_LENGTH).fill(''));
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [cooldown, setCooldown] = useState(0);

  const inputRefs = useRef<(HTMLInputElement | null)[]>([]);

  const strength = useMemo(() => getPasswordStrength(newPassword), [newPassword]);
  const passwordMismatch = confirmPassword.length > 0 && newPassword !== confirmPassword;

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setInterval(() => {
      setCooldown(prev => {
        if (prev <= 1) {
          clearInterval(timer);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldown]);

  useEffect(() => {
    if (step === 'otp') {
      inputRefs.current[0]?.focus();
    }
  }, [step]);

  const focusOtpIndex = useCallback((index: number) => {
    inputRefs.current[Math.min(Math.max(index, 0), OTP_LENGTH - 1)]?.focus();
  }, []);

  const applyOtpDigits = useCallback(
    (digits: string, startIndex = 0) => {
      const sanitized = digits.replace(/\D/g, '');
      if (!sanitized) return false;

      setOtp(prev => {
        const next = [...prev];
        let cursor = Math.min(Math.max(startIndex, 0), OTP_LENGTH - 1);
        for (const char of sanitized) {
          if (cursor >= OTP_LENGTH) break;
          next[cursor] = char;
          cursor += 1;
        }
        const nextEmpty = next.findIndex(v => !v);
        focusOtpIndex(nextEmpty === -1 ? OTP_LENGTH - 1 : nextEmpty);
        return next;
      });
      return true;
    },
    [focusOtpIndex]
  );

  const handleRequestCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = email.trim();
    if (!cleanEmail) return;

    setLoading(true);
    try {
      await authApi.forgotPassword(cleanEmail);
      toast.success('If an account exists for that email, a 6-digit code has been sent.');
      setOtp(Array(OTP_LENGTH).fill(''));
      setCooldown(60);
      setStep('otp');
    } catch (err: any) {
      toast.error(getUserErrorMessage(err, 'Could not send reset code. Please try again.'));
    } finally {
      setLoading(false);
    }
  };

  const handleOtpChange = (index: number, value: string) => {
    const digitsOnly = value.replace(/\D/g, '');
    if (!digitsOnly) {
      setOtp(prev => {
        const next = [...prev];
        next[index] = '';
        return next;
      });
      return;
    }
    if (digitsOnly.length > 1) {
      applyOtpDigits(digitsOnly, index);
      return;
    }
    setOtp(prev => {
      const next = [...prev];
      next[index] = digitsOnly;
      return next;
    });
    if (index < OTP_LENGTH - 1) {
      focusOtpIndex(index + 1);
    }
  };

  const handleOtpKeyDown = (index: number, e: React.KeyboardEvent) => {
    if (e.key === 'Backspace' && !otp[index] && index > 0) {
      focusOtpIndex(index - 1);
    }
    if (e.key === 'ArrowLeft' && index > 0) {
      e.preventDefault();
      focusOtpIndex(index - 1);
    }
    if (e.key === 'ArrowRight' && index < OTP_LENGTH - 1) {
      e.preventDefault();
      focusOtpIndex(index + 1);
    }
  };

  const handleOtpPaste = (e: React.ClipboardEvent, index: number) => {
    e.preventDefault();
    const pasted = e.clipboardData.getData('text');
    if (!applyOtpDigits(pasted, index)) {
      toast.error('Paste a valid 6-digit code.');
    }
  };

  const handleVerifyCode = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const code = otp.join('');
    if (code.length !== OTP_LENGTH) {
      toast.error('Please enter the full 6-digit code.');
      return;
    }

    setLoading(true);
    try {
      const res = await authApi.verifyOtp(undefined, code, 'forgotpassword', email.trim());
      const token = res.data?.data?.reset_token;
      if (!token) {
        toast.error('Could not verify code. Please request a new one.');
        return;
      }
      setResetToken(token);
      setStep('reset');
    } catch (err: any) {
      toast.error(getUserErrorMessage(err, 'Invalid or expired code. Please try again.'));
      setOtp(Array(OTP_LENGTH).fill(''));
      inputRefs.current[0]?.focus();
    } finally {
      setLoading(false);
    }
  };

  const handleResend = async () => {
    if (cooldown > 0 || !email.trim()) return;
    setResending(true);
    try {
      await authApi.resendOtp(email.trim(), 'forgotpassword');
      toast.success('If an account exists for that email, a new code has been sent.');
      setCooldown(60);
    } catch (err: any) {
      toast.error(getUserErrorMessage(err, 'Failed to resend code.'));
    } finally {
      setResending(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 8) {
      toast.error('Password must be at least 8 characters.');
      return;
    }
    if (passwordMismatch) {
      toast.error('Passwords do not match.');
      return;
    }

    setLoading(true);
    try {
      await authApi.resetPassword(resetToken, newPassword, confirmPassword);
      toast.success('Password reset successfully. Please log in.');
      navigate('/login', { replace: true, state: { email: email.trim() } });
    } catch (err: any) {
      toast.error(getUserErrorMessage(err, 'Failed to reset password. Please request a new code.'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="forgot-page">
      <div className="forgot-page__accent-bar" />
      <div className="forgot-page__container fade-in">
        <Link to="/" className="forgot-page__logo">
          <Logo />
        </Link>

        {step === 'email' && (
          <>
            <div className="forgot-page__icon-wrap">
              <i className="fa-solid fa-key" />
            </div>
            <h1 className="forgot-page__heading">Reset your password</h1>
            <p className="forgot-page__sub">
              Enter the email linked to your account and we will send you a 6-digit verification code.
            </p>
            <form onSubmit={handleRequestCode} className="forgot-page__form">
              <Input
                label="Email address"
                icon="fa-solid fa-envelope"
                type="email"
                autoComplete="email"
                placeholder="you@example.com"
                value={email}
                onChange={e => setEmail(e.target.value)}
                required
              />
              <Button type="submit" variant="primary" size="lg" fullWidth loading={loading}>
                Send reset code
              </Button>
            </form>
            <p className="forgot-page__footer">
              Remembered it? <Link to="/login" className="forgot-page__link">Back to log in</Link>
            </p>
          </>
        )}

        {step === 'otp' && (
          <>
            <div className="forgot-page__icon-wrap">
              <i className="fa-solid fa-envelope-open-text" />
            </div>
            <h1 className="forgot-page__heading">Enter verification code</h1>
            <p className="forgot-page__sub">
              We sent a 6-digit code to <strong>{email}</strong>. Enter it below to set a new password.
            </p>
            <form onSubmit={handleVerifyCode} className="forgot-page__form">
              <div className="forgot-page__otp-inputs">
                {otp.map((digit, i) => (
                  <input
                    key={i}
                    ref={el => { inputRefs.current[i] = el; }}
                    type="text"
                    inputMode="numeric"
                    maxLength={1}
                    className="forgot-page__otp-input"
                    value={digit}
                    onChange={e => handleOtpChange(i, e.target.value)}
                    onKeyDown={e => handleOtpKeyDown(i, e)}
                    onPaste={e => handleOtpPaste(e, i)}
                    onFocus={e => e.currentTarget.select()}
                    autoComplete="one-time-code"
                    aria-label={`Reset code digit ${i + 1}`}
                    pattern="[0-9]*"
                  />
                ))}
              </div>
              <Button type="submit" variant="primary" size="lg" fullWidth loading={loading}>
                Verify code
              </Button>
            </form>
            <div className="forgot-page__resend">
              <span>Didn&apos;t receive the code?</span>
              <button
                type="button"
                className="forgot-page__resend-btn"
                onClick={handleResend}
                disabled={cooldown > 0 || resending}
              >
                {resending ? 'Sending...' : cooldown > 0 ? `Resend in ${cooldown}s` : 'Resend code'}
              </button>
            </div>
            <p className="forgot-page__footer">
              <button
                type="button"
                className="forgot-page__text-btn"
                onClick={() => setStep('email')}
              >
                Use a different email
              </button>
            </p>
          </>
        )}

        {step === 'reset' && (
          <>
            <div className="forgot-page__icon-wrap">
              <i className="fa-solid fa-lock" />
            </div>
            <h1 className="forgot-page__heading">Set a new password</h1>
            <p className="forgot-page__sub">
              Choose a strong password with at least 8 characters.
            </p>
            <form onSubmit={handleResetPassword} className="forgot-page__form">
              <div>
                <Input
                  label="New password"
                  icon="fa-solid fa-lock"
                  type="password"
                  autoComplete="new-password"
                  placeholder="At least 8 characters"
                  value={newPassword}
                  onChange={e => setNewPassword(e.target.value)}
                  minLength={8}
                  required
                />
                {newPassword.length > 0 && (
                  <div className="forgot-page__strength">
                    <div className="forgot-page__strength-bar">
                      {[1, 2, 3, 4].map(i => (
                        <div
                          key={i}
                          className="forgot-page__strength-segment"
                          style={{ background: i <= strength ? STRENGTH_COLORS[strength] : undefined }}
                        />
                      ))}
                    </div>
                    <span className="forgot-page__strength-label" style={{ color: STRENGTH_COLORS[strength] }}>
                      {STRENGTH_LABELS[strength]}
                    </span>
                  </div>
                )}
              </div>
              <Input
                label="Confirm new password"
                icon="fa-solid fa-lock"
                type="password"
                autoComplete="new-password"
                placeholder="Re-enter your new password"
                value={confirmPassword}
                onChange={e => setConfirmPassword(e.target.value)}
                error={passwordMismatch ? 'Passwords do not match' : undefined}
                required
              />
              <Button type="submit" variant="primary" size="lg" fullWidth loading={loading}>
                Reset password
              </Button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
