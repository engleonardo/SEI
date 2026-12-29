import { memo, useMemo } from 'react';
import { markdownToSafeHtml } from '../editor/richText';
import { classNames } from '../utils';

export interface CardDescriptionProps {
  text: string;
  compact?: boolean;
  className?: string;
}

/**
 * Renderiza a descrição do cartão em Markdown (o mesmo formato usado pelo
 * Trello). HTML bruto fica desativado; links abrem em nova aba.
 */
export const CardDescription = memo(function CardDescription({
  text,
  compact = false,
  className,
}: CardDescriptionProps) {
  const html = useMemo(() => markdownToSafeHtml(text), [text]);
  return (
    <div
      className={classNames('sf-markdown', compact && 'sf-markdown--compact', className)}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
});
