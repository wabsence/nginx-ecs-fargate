import * as pulumi from "@pulumi/pulumi";
import * as aws from "@pulumi/aws";
import * as awsx from "@pulumi/awsx";

// Create a VPC with public and private subnets
const vpc = new awsx.ec2.Vpc("nginx-vpc", {
    cidrBlock: "10.0.0.0/16",
    numberOfAvailabilityZones: 2,
    natGateways: {
        strategy: "None", 
    },
});

// ECS Cluster Creation
const cluster = new aws.ecs.Cluster("nginx-cluster", {
    name: "nginx-cluster",
});

// Security Group for ALB
const albSecurityGroup = new aws.ec2.SecurityGroup("alb-sg", {
    vpcId: vpc.vpcId,
    description: "Allow HTTP traffic to ALB",
    ingress: [
        {
            protocol: "tcp",
            fromPort: 80,
            toPort: 80,
            cidrBlocks: ["0.0.0.0/0"],
            description: "Allow HTTP from anywhere",
        },
    ],
    egress: [
        {
            protocol: "-1",
            fromPort: 0,
            toPort: 0,
            cidrBlocks: ["0.0.0.0/0"],
            description: "Allow all outbound traffic",
        },
    ],
});

// Application Load Balancer (FIXED: Single ALB with security group)
const alb = new aws.lb.LoadBalancer("nginx-alb", {
    loadBalancerType: "application",
    subnets: vpc.publicSubnetIds,
    securityGroups: [albSecurityGroup.id],
});

// Target Group for ECS Service
const targetGroup = new aws.lb.TargetGroup("nginx-tg", {
    port: 80,
    protocol: "HTTP",
    targetType: "ip",
    vpcId: vpc.vpcId,
    healthCheck: {
        enabled: true,
        path: "/",
        protocol: "HTTP",
        matcher: "200",
        interval: 30,
        timeout: 5,
        healthyThreshold: 2,
        unhealthyThreshold: 2,
    },
});

// ALB Listener
const listener = new aws.lb.Listener("nginx-listener", {
    loadBalancerArn: alb.arn,
    port: 80,
    protocol: "HTTP",
    defaultActions: [
        {
            type: "forward",
            targetGroupArn: targetGroup.arn,
        },
    ],
});

// Security Group for ECS Tasks
const ecsSecurityGroup = new aws.ec2.SecurityGroup("ecs-sg", {
    vpcId: vpc.vpcId,
    description: "Allow traffic from ALB to ECS tasks",
    ingress: [
        {
            protocol: "tcp",
            fromPort: 80,
            toPort: 80,
            securityGroups: [albSecurityGroup.id],
            description: "Allow HTTP from ALB",
        },
    ],
    egress: [
        {
            protocol: "-1",
            fromPort: 0,
            toPort: 0,
            cidrBlocks: ["0.0.0.0/0"],
            description: "Allow all outbound traffic",
        },
    ],
});

// IAM Role for ECS Task Execution
const taskExecutionRole = new aws.iam.Role("ecs-task-execution-role", {
    assumeRolePolicy: JSON.stringify({
        Version: "2012-10-17",
        Statement: [
            {
                Action: "sts:AssumeRole",
                Effect: "Allow",
                Principal: {
                    Service: "ecs-tasks.amazonaws.com",
                },
            },
        ],
    }),
});

// Attach the AWS managed policy for ECS task execution
const taskExecutionRolePolicyAttachment = new aws.iam.RolePolicyAttachment(
    "ecs-task-execution-role-policy",
    {
        role: taskExecutionRole.name,
        policyArn: "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy",
    }
);

// Add CloudWatch Logs CreateLogGroup permission
const cloudWatchLogsPolicy = new aws.iam.RolePolicy("ecs-cloudwatch-logs-policy", {
    role: taskExecutionRole.id,
    policy: JSON.stringify({
        Version: "2012-10-17",
        Statement: [
            {
                Effect: "Allow",
                Action: [
                    "logs:CreateLogGroup"
                ],
                Resource: "arn:aws:logs:*:*:log-group:/ecs/*"
            }
        ]
    })
});

// ECS Task Definition
const taskDefinition = new aws.ecs.TaskDefinition("nginx-task", {
    family: "nginx-task",
    cpu: "256",
    memory: "512",
    networkMode: "awsvpc",
    requiresCompatibilities: ["FARGATE"],
    executionRoleArn: taskExecutionRole.arn,
    containerDefinitions: JSON.stringify([
        {
            name: "nginx",
            image: "nginx:latest",
            cpu: 256,
            memory: 512,
            essential: true,
            portMappings: [
                {
                    containerPort: 80,
                    protocol: "tcp",
                },
            ],
            logConfiguration: {
                logDriver: "awslogs",
                options: {
                    "awslogs-group": "/ecs/nginx",
                    "awslogs-region": aws.config.region,
                    "awslogs-stream-prefix": "nginx",
                    "awslogs-create-group": "true",
                },
            },
        },
    ]),
});

// ECS Service
const service = new aws.ecs.Service("nginx-service", {
    cluster: cluster.arn,
    desiredCount: 1,
    launchType: "FARGATE",
    taskDefinition: taskDefinition.arn,
    networkConfiguration: {
        assignPublicIp: true,
        subnets: vpc.publicSubnetIds, 
        securityGroups: [ecsSecurityGroup.id],
    },
    loadBalancers: [
        {
            targetGroupArn: targetGroup.arn,
            containerName: "nginx",
            containerPort: 80,
        },
    ],
}, {
    dependsOn: [listener],
});

// Export the ALB DNS name
export const albUrl = pulumi.interpolate`http://${alb.dnsName}`;
export const vpcId = vpc.vpcId;
export const clusterId = cluster.id;
export const serviceName = service.name;