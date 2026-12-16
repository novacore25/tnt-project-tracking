import { auth } from '@/auth';
import ExtLoginClient from './ExtLoginClient';

export const dynamic = 'force-dynamic';

export default async function ExtLoginPage({
  searchParams,
}: {
  searchParams: Promise<{ code?: string }>;
}) {
  const params = await searchParams;
  const code = (params?.code || '').trim();
  const session = await auth();

  return (
    <ExtLoginClient
      code={code}
      user={
        session?.user?.email
          ? {
              email: session.user.email,
              name: session.user.name || session.user.email,
            }
          : null
      }
    />
  );
}
