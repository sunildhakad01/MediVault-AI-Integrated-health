import * as React from 'react';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { cn } from '../../lib/cn';

// Radix tabs: arrow keys move between tabs, the panel is labelled by its tab.

export const Tabs = TabsPrimitive.Root;

export function TabsList({ className, ...props }: React.ComponentPropsWithoutRef<typeof TabsPrimitive.List>) {
  return (
    <TabsPrimitive.List className={cn('flex gap-1 overflow-x-auto border-b border-gray-200', className)} {...props} />
  );
}

export function TabsTrigger({ className, ...props }: React.ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      className={cn(
        'min-h-[44px] whitespace-nowrap border-b-2 border-transparent px-4 text-sm font-medium text-gray-700',
        'hover:text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700',
        'data-[state=active]:border-teal-700 data-[state=active]:text-teal-800',
        className,
      )}
      {...props}
    />
  );
}

export function TabsContent({ className, ...props }: React.ComponentPropsWithoutRef<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      className={cn('pt-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-700', className)}
      {...props}
    />
  );
}
