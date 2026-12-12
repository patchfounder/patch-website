import { useEffect } from 'react';
import Header from './components/Header.jsx';
import Hero from './components/Hero.jsx';
import ProductShowcase from './components/ProductShowcase.jsx';
import WhyPatch from './components/WhyPatch.jsx';
import Stats from './components/Stats.jsx';
import Testimonials from './components/Testimonials.jsx';
import Pricing from './components/Pricing.jsx';
import Vision from './components/Vision.jsx';
import FirmEnquiries from './components/FirmEnquiries.jsx';
import PatchChat from './components/PatchChat.jsx';
import AppDownloadCTA from './components/AppDownloadCTA.jsx';
import Footer from './components/Footer.jsx';

export default function App() {
  useEffect(() => {
    // A fragment from another page may be resolved before React renders its target.
    const sectionId = window.location.hash.slice(1);
    if (sectionId) {
      document.getElementById(sectionId)?.scrollIntoView({ behavior: 'instant' });
    }
  }, []);

  return (
    <>
      <Header />
      <main className="landing-main">
        <Hero />
        <ProductShowcase />
        <WhyPatch />
        <Stats />
        <Testimonials />
        <Pricing />
        <Vision />
        <FirmEnquiries />
        <PatchChat />
        <AppDownloadCTA />
      </main>
      <Footer />
    </>
  );
}
