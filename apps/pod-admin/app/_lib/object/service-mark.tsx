/**
 * A third-party service's real mark, drawn from the ONE registry
 * (`@synap-core/types/service-marks`): pod admin's twin of the web
 * `ServiceMark` (`@synap-core/web/object-registry/react`), which pod admin
 * cannot import. Unknown ids draw the neutral glyph named by `humanizeToken`,
 * never a raw id. Brand colours are content, exempt from tokens-only
 * (`ui-rules.md`, "Third-party service marks").
 */

import {
  resolveServiceMark,
  type ServiceMarkVariant,
} from "@synap-core/types/service-marks";

export function ServiceMark({
  service,
  size = 16,
  variant = "color",
  decorative = false,
  className,
}: {
  /** Loose service id (`whatsapp`, `hcloud`, a channel's source). */
  service: string | null | undefined;
  /** Rendered px (square). */
  size?: number;
  /** `color` on identity surfaces, `mono` (`currentColor`) in dense chrome. */
  variant?: ServiceMarkVariant;
  /** True when the service is named beside the mark. */
  decorative?: boolean;
  className?: string;
}) {
  const mark = resolveServiceMark(service, variant);
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      className={`shrink-0 ${className ?? ""}`}
      role={decorative ? undefined : "img"}
      aria-hidden={decorative ? true : undefined}
      aria-label={decorative ? undefined : mark.name}
      focusable="false"
      data-service-mark={mark.known ? mark.id : "generic"}
    >
      <path d={mark.path} fill={mark.fill} fillRule={mark.fillRule} />
    </svg>
  );
}
