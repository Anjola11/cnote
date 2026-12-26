import { useState, useRef, useEffect } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { gsap } from 'gsap';
import toast from 'react-hot-toast';
import { useAuth } from '../context/AuthContext';
import { getUserErrorMessage } from '../services/api';
import Input from '../components/ui/Input';
import Button from '../components/ui/Button';
import Logo from '../components/ui/Logo';
import './LoginPage.css';

function isSafeReturnTo(path: unknown): path is string {
  return typeof path === 'string' && path.startsWith('/') && !path.startsWith('//') && path !== '/login';
}

export default function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const locationState = location.state as { email?: string; from?: unknown } | null;

  const [email, setEmail] = useState(locationState?.email || '');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);

  const formRef = useRef<HTMLDivElement>(null);
  const brandRef = useRef<HTMLDivElement>(null);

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
    setLoading(true);
    try {
      await login(email, password);
      const returnTo = isSafeReturnTo(locationState?.from) ? locationState.from : '/feed';
      navigate(returnTo, { replace: true });
    } catch (err: any) {
      const raw = err.response?.data?.message || err.response?.data?.detail || '';
      const lower = raw.toLowerCase();
      if (lower.includes('not verified') || lower.includes('verify your') || lower.includes('account not verified')) {
        const uidMatch = raw.match(/\[UID:([a-f0-9-]+)\]/i);
        const uid = uidMatch ? uidMatch[1] : null;

        toast.error('Please verify your email to continue.');
        navigate('/verify', { state: { email, uid } });
      } else {
        toast.error(getUserErrorMessage(err, 'Login failed. Please try again.'));
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-page">
      {/* Mobile accent bar */}
      <div className="login-page__accent-bar" />

      {/* Left brand panel (desktop only) */}
      <div className="login-page__brand" ref={brandRef}>
        <div className="login-page__brand-content">
          <h1 className="login-page__brand-headline">
            <em>"Words outlast everything."</em>
          </h1>
          <div className="login-page__brand-features">
            <div className="login-page__brand-feature">
              <i className="fa-solid fa-lock-open" aria-hidden="true" />
              <span>Private and secure</span>
            </div>
            <div className="login-page__brand-feature">
              <i className="fa-solid fa-bolt" aria-hidden="true" />
              <span>Instant autosave</span>
            </div>
            <div className="login-page__brand-feature">
              <i className="fa-solid fa-palette" aria-hidden="true" />
              <span>Focused reading and writing</span>
            </div>
          </div>
        </div>
        <i className="fa-solid fa-feather-pointed login-page__brand-deco" aria-hidden="true" />
      </div>

      {/* Right form panel */}
      <div className="login-page__form-panel">
        <div className="login-page__form-container" ref={formRef}>
          <Link to="/" className="login-page__logo">
            <Logo />
          </Link>

          <h2 className="login-page__heading">Sign in to Cnote</h2>
          <p className="login-page__sub">
            Don&apos;t have an account?{' '}
            <Link to="/signup" className="login-page__link">Sign up</Link>
          </p>

          <form onSubmit={handleSubmit}>
            <div className="login-page__fields">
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
              <Input
                label="Password"
                icon="fa-solid fa-lock"
                type="password"
                autoComplete="current-password"
                placeholder="Enter your password"
                value={password}
                onChange={e => setPassword(e.target.value)}
                required
              />
              <div className="login-page__forgot">
                <Link to="/forgot-password" state={{ email }} className="login-page__link">
                  Forgot password?
                </Link>
              </div>

              <Button
                type="submit"
                variant="primary"
                size="lg"
                fullWidth
                loading={loading}
                icon="fa-solid fa-arrow-right-to-bracket"
              >
                Log in
              </Button>
            </div>
          </form>

        </div>
      </div>
    </div>
  );
}
