import { AuthHeader } from '@/components/features/auth-header';
import { MAIN_CONTENT_ID } from '@/lib/main-content';

export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div className="min-h-screen flex items-center justify-center bg-muted/30 relative">
      <AuthHeader />
      <main id={MAIN_CONTENT_ID} tabIndex={-1} className="min-h-screen flex flex-col items-center justify-center p-8 focus:outline-hidden">
        {children}
      </main>
    </div>
  );
}
