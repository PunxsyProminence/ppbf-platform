/** @jest-environment jsdom */
import { render } from '@testing-library/react';

import DonationQr from './DonationQr';
import { DONATION_LINKS } from '@/src/shared/donationLinks';
import { decodeQr } from '@/src/testing/decodeQr';

test.each(Object.entries(DONATION_LINKS))('the %s code decodes to exactly its link', (_name, link) => {
  const { container } = render(<DonationQr link={link} label="Donate" />);
  const svg = container.querySelector('svg') as SVGSVGElement;
  expect(svg.getAttribute('aria-label')).toBe('QR code: Donate');
  expect(decodeQr(svg)).toBe(link);
});
