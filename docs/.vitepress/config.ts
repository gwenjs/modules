import { defineConfig } from 'vitepress'

export default defineConfig({
  title: 'GWEN Modules',
  description: 'Browse official and community modules for the GWEN game engine',
  base: '/modules/',
  locales: {
    // Only the guide is in French: the menu goes from one guide to the other, on every page.
    root: { label: 'English', lang: 'en', link: '/contributing' },
    fr: {
      label: 'Français',
      lang: 'fr',
      link: '/fr/contributing',
      themeConfig: {
        nav: [
          { text: 'Voir les modules', link: '/browse' },
          { text: 'Proposer un module', link: '/fr/contributing' },
        ],
      },
    },
  },
  themeConfig: {
    i18nRouting: false,
    logoLink: '/modules/',
    notFound: { linkText: 'Go to the guide', linkLabel: 'go to the guide' },
    nav: [
      { text: 'Browse Modules', link: '/browse' },
      { text: 'Submit a Module', link: '/contributing' },
    ],
    socialLinks: [{ icon: 'github', link: 'https://github.com/gwenjs/modules' }],
    footer: {
      message: 'Released under the MIT License.',
      copyright: 'Copyright © 2026 GWEN contributors',
    },
  },
})
