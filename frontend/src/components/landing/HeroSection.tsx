import { useRef, useEffect } from 'react';
import { gsap } from 'gsap';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import Button from '../ui/Button';
import './HeroSection.css';

export default function HeroSection() {
  const { user } = useAuth();
  const badgeRef = useRef<HTMLDivElement>(null);
  const headlineRef = useRef<HTMLHeadingElement>(null);
  const subRef = useRef<HTMLParagraphElement>(null);
  const ctaRef = useRef<HTMLDivElement>(null);
  const mockupRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const tl = gsap.timeline({ delay: 0.05 });
    tl.from(badgeRef.current, { opacity: 0, y: 20, duration: 0.5, ease: 'power3.out', clearProps: 'opacity,transform' })
      .from(headlineRef.current, { opacity: 0, y: 30, duration: 0.6, ease: 'power3.out', clearProps: 'opacity,transform' }, '-=0.3')
      .from(subRef.current, { opacity: 0, y: 20, duration: 0.5, ease: 'power2.out', clearProps: 'opacity,transform' }, '-=0.3')
      .from(ctaRef.current, { opacity: 0, y: 20, duration: 0.4, ease: 'power2.out', clearProps: 'opacity,transform' }, '-=0.2')
      .from(mockupRef.current, { opacity: 0, y: 40, scale: 0.97, duration: 0.7, ease: 'expo.out', clearProps: 'opacity,transform' }, '-=0.3');
    return () => { tl.kill(); };
  }, []);

  return (
    <section className="hero">
      <div className="hero__content">
        <div ref={badgeRef} className="hero__badge">
          <i className="fa-solid fa-feather-pointed" aria-hidden="true" />
          <span>Code, scripture, and notes in one workspace</span>
        </div>

        <h1 ref={headlineRef} className="hero__headline">
          Write <em>freely.</em><br />Think clearly.
        </h1>

        <p ref={subRef} className="hero__sub">
          A calm journal for the code you write, the verses that stay with you,
          and the thoughts you want to keep.
        </p>

        <div ref={ctaRef} className="hero__cta">
          <Link to={user ? '/feed' : '/signup'}>
            <Button variant="primary" size="lg" icon="fa-solid fa-arrow-right">
              {user ? 'Open workspace' : "Start writing — it's free"}
            </Button>
          </Link>
          <a href="#features">
            <Button variant="ghost" size="lg">
              See how it works
            </Button>
          </a>
        </div>

        <div ref={mockupRef} className="hero__mockup">
          <div className="hero__mockup-frame">
            <div className="hero__mockup-toolbar">
              <div className="hero__mockup-dots">
                <span /><span /><span />
              </div>
              <span className="hero__mockup-tab">Morning Devotional — Psalm 23</span>
            </div>
            <div className="hero__mockup-content">
              <div className="hero__mockup-badge">
                <i className="fa-solid fa-book-bible" aria-hidden="true" />
                <span>Spiritual</span>
              </div>
              <h3>Morning Devotional — Psalm 23</h3>
              <p className="hero__mockup-text">
                Today I meditated on Psalm 23 during my quiet time.
              </p>
              <blockquote>
                "The Lord is my shepherd; I shall not want. He maketh me to lie
                down in green pastures: he leadeth me beside the still waters."
              </blockquote>
              <h4>What This Means to Me</h4>
              <p className="hero__mockup-text">
                The image of a shepherd is deeply personal. A shepherd doesn't
                just lead — he protects, provides, and knows each sheep by name.
              </p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
