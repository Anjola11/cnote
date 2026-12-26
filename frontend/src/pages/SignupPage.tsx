import { useState, useRef, useEffect, useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { gsap } from 'gsap';
import toast from 'react-hot-toast';
import { useAuth } from '../context/AuthContext';
import { getUserErrorMessage } from '../services/api';
import Input from '../components/ui/Input';
import Button from '../components/ui/Button';
import Logo from '../components/ui/Logo';
import './SignupPage.css';

function getPasswordStrength(pw: string) {
  let score = 0;
  if (pw.length >= 8) score++;
  if (/[A-Z]/.test(pw)) score++;
  if (/[0-9]/.test(pw)) score++;
  if (/[^A-Za-z0-9]/.test(pw)) score++;
  return score;
}

const STRENGTH_LABELS = ['', 'Weak', 'Fair', 'Good', 'Strong'];
const STRENGTH_COLORS = ['', '#EF4444', '#F97316', '#EAB308', 'var(--success)'];

export default function SignupPage() {
  const { signup } = useAuth();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);

  const formRef = useRef<HTMLDivElement>(null);
  const brandRef = useRef<HTMLDivElement>(null);

  const strength = useMemo(() => getPasswordStrength(password), [password]);
  const passwordMismatch = confirmPassword.length > 0 && password !== confirmPassword;

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const animations: gsap.core.Tween[] = [];
    if (formRef.current) {
      animations.push(
        gsap.from(formRef.current.children, {
          opacity: 0,
          y: 16,
          duration: 0.4,
          stagger: 0.07,
          delay: 0.1,
          ease: 'power2.out',
          clearProps: 'opacity,transform',
        })
      );
    }
    if (brandRef.current) {
      animations.push(
        gsap.from(brandRef.current.children, {
          opacity: 0,
          y: 20,
          duration: 0.5,
          stagger: 0.1,
          delay: 0.05,
          ease: 'power3.out',
          clearProps: 'opacity,transform',
        })
      );
    }
    return () => {
      animations.forEach(tween => tween.kill());
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password.length < 8) {
      toast.error('Password must be at least 8 characters');
      return;
    }
    if (passwordMismatch) {
      toast.error('Passwords do not match');
      return;
    }
    setLoading(true);
    try {
      await signup(email.trim(), password, confirmPassword);
      navigate('/verify', { state: { email: email.trim(), fromSignup: true } });
    } catch (err: any) {
      toast.error(getUserErrorMessage(err, 'Signup failed. Please try again.'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="signup-page">
      <div className="signup-page__accent-bar" />

      {/* Brand panel */}
      <div className="signup-page__brand" ref={brandRef}>
        <div className="signup-page__brand-content">
          <h1 className="signup-page__brand-headline">
            <em>"Start your story today."</em>
          </h1>
          <div className="signup-page__brand-features">
            <div className="signup-page__brand-feature">
              <i className="fa-solid fa-lock-open" aria-hidden="true" />
              <span>Private and secure</span>
            </div>
            <div className="signup-page__brand-feature">
              <i className="fa-solid fa-bolt" aria-hidden="true" />
              <span>Instant autosave</span>
            </div>
            <div className="signup-page__brand-feature">
              <i className="fa-solid fa-palette" aria-hidden="true" />
              <span>Focused reading and writing</span>
            </div>
          </div>
        </div>
        <i className="fa-solid fa-feather-pointed signup-page__brand-deco" aria-hidden="true" />
      </div>

      {/* Form panel */}
      <div className="signup-page__form-panel">
        <div className="signup-page__form-container" ref={formRef}>
          <Link to="/" className="signup-page__logo">
            <Logo />
          </Link>

          <h2 className="signup-page__heading">Create your account</h2>
          <p className="signup-page__sub">
            Already have an account?{' '}
            <Link to="/login" className="signup-page__link">Log in</Link>
          </p>

          <form onSubmit={handleSubmit}>
            <div className="signup-page__fields">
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
              <div>
                <Input
                  label="Password"
                  icon="fa-solid fa-lock"
                  type="password"
                  autoComplete="new-password"
                  placeholder="At least 8 characters"
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  required
                  minLength={8}
                />
                {password.length > 0 && (
                  <div className="signup-page__strength">
                    <div className="signup-page__strength-bar">
                      {[1, 2, 3, 4].map(i => (
                        <div
                          key={i}
                          className="signup-page__strength-segment"
                          style={{ background: i <= strength ? STRENGTH_COLORS[strength] : undefined }}
                        />
                      ))}
                    </div>
                    <span className="signup-page__strength-label" style={{ color: STRENGTH_COLORS[strength] }}>
                      {STRENGTH_LABELS[strength]}
                    </span>
                  </div>
                )}
              </div>
              <Input
                label="Confirm Password"
                icon="fa-solid fa-lock"
                type="password"
                autoComplete="new-password"
                placeholder="Re-enter your password"
                value={confirmPassword}
                onChange={e => setConfirmPassword(e.target.value)}
                error={passwordMismatch ? 'Passwords do not match' : undefined}
                required
                minLength={8}
              />

              <Button
                type="submit"
                variant="primary"
                size="lg"
                fullWidth
                loading={loading}
                icon="fa-solid fa-user-plus"
              >
                Create account
              </Button>
            </div>
          </form>

          <p className="signup-page__terms">
            By signing up, you agree to our Terms and Privacy Policy.
          </p>
        </div>
      </div>
    </div>
  );
}
