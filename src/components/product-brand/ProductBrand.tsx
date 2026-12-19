import React from "react";
import { ProductMark } from "./ProductMark";

interface ProductBrandProps {
  name?: string;
  subtitle?: string;
  className?: string;
}

export const ProductBrand: React.FC<ProductBrandProps> = ({
  name = "NodePilot",
  subtitle,
  className = "",
}) => {
  return (
    <span className={`flex min-w-0 items-center gap-2.5 ${className}`}>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
        <ProductMark className="size-5" />
      </span>
      <span className="min-w-0">
        <span className="block truncate text-sm font-semibold text-foreground">{name}</span>
        {subtitle && (
          <span className="block truncate text-xs text-muted">{subtitle}</span>
        )}
      </span>
    </span>
  );
};
