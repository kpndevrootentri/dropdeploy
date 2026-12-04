import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { ProjectTerminal } from '@/components/features/terminal';
import type { ProjectDetail } from './types';

export function AdvancedPanel({ project }: { project: ProjectDetail }): React.ReactElement {
  const liveDeployment = project.liveDeployment;
  const containerName = `dropdeploy-${project.slug}`;

  return (
    <div className="space-y-6">
      {!liveDeployment ? (
        <Card>
          <CardHeader>
            <CardTitle as="h2" className="text-base">No Deployment</CardTitle>
            <CardDescription>
              Deploy your project first to open a terminal.
            </CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle as="h2" className="text-base">Terminal</CardTitle>
            <CardDescription>
              Run commands inside your container's shell
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ProjectTerminal projectId={project.id} containerName={containerName} />
          </CardContent>
        </Card>
      )}
    </div>
  );
}
