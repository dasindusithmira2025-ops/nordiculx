// @vitest-environment jsdom
import { createElement, type ComponentProps } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ProductMedia } from '@/components/commerce/product-media';

vi.mock('next/image', () => ({
  default: ({ src, alt, onLoad, onError }: ComponentProps<'img'>) =>
    createElement('img', { src, alt, onLoad, onError }),
}));

it('keeps the portrait stage during loading and after image failure', () => {
  const { container, rerender } = render(
    <ProductMedia
      src="/media/fixture.webp"
      alt="Synthetic product"
      sizes="200px"
    />,
  );
  const frame = container.firstElementChild!;
  expect(frame.classList.contains('aspect-3/4')).toBe(true);
  expect(frame.querySelector('.animate-pulse')).not.toBeNull();
  fireEvent.error(screen.getByAltText('Synthetic product'));
  expect(screen.getByText('No image')).toBeTruthy();
  expect(container.firstElementChild).toBe(frame);
  rerender(
    <ProductMedia
      src="/media/second.webp"
      alt="Synthetic product"
      sizes="200px"
    />,
  );
  fireEvent.load(screen.getByAltText('Synthetic product'));
  expect(container.querySelector('.animate-pulse')).toBeNull();
  expect(screen.queryByText('No image')).toBeNull();
});

it('does not request invalid or missing images or eagerly mount hover photographs', () => {
  const { rerender } = render(
    <ProductMedia src="invalid" alt="" sizes="200px" />,
  );
  expect(screen.getByText('No image')).toBeTruthy();
  rerender(
    <ProductMedia
      src="/media/fixture.webp"
      hoverSrc="/media/hover.webp"
      alt="Synthetic product"
      sizes="200px"
    />,
  );
  expect(screen.getAllByRole('img')).toHaveLength(1);
  expect(document.querySelector('img[src="/media/hover.webp"]')).toBeNull();
});
