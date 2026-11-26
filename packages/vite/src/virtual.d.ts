declare module 'virtual:taktful/graphics' {
  import type { GraphicDescriptor } from '@taktful/schema';

  interface HarnessGraphic {
    id: string;
    descriptor(): Promise<GraphicDescriptor>;
    main(): Promise<CustomElementConstructor>;
  }

  const graphics: HarnessGraphic[];
  export default graphics;
}

declare module '*.css' {}
