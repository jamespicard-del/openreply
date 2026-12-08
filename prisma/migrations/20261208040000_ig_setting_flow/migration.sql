-- CreateTable
CREATE TABLE "IgConversation" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "automationId" TEXT NOT NULL,
    "instagramAccountId" TEXT NOT NULL,
    "commenterId" TEXT NOT NULL,
    "commenterName" TEXT,
    "recipientHash" TEXT NOT NULL,
    "windowOpenedAt" TIMESTAMP(3),
    "linkSentAt" TIMESTAMP(3),
    "convertedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IgConversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IgNudgeDelivery" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "slot" TEXT NOT NULL,
    "kind" TEXT,
    "sentAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IgNudgeDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "IgConversation_recipientHash_idx" ON "IgConversation"("recipientHash");

-- CreateIndex
CREATE INDEX "IgConversation_instagramAccountId_commenterId_idx" ON "IgConversation"("instagramAccountId", "commenterId");

-- CreateIndex
CREATE UNIQUE INDEX "IgConversation_automationId_commenterId_key" ON "IgConversation"("automationId", "commenterId");

-- CreateIndex
CREATE INDEX "IgNudgeDelivery_conversationId_idx" ON "IgNudgeDelivery"("conversationId");

-- CreateIndex
CREATE UNIQUE INDEX "IgNudgeDelivery_conversationId_slot_key" ON "IgNudgeDelivery"("conversationId", "slot");

-- AddForeignKey
ALTER TABLE "IgConversation" ADD CONSTRAINT "IgConversation_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IgConversation" ADD CONSTRAINT "IgConversation_automationId_fkey" FOREIGN KEY ("automationId") REFERENCES "Automation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IgConversation" ADD CONSTRAINT "IgConversation_instagramAccountId_fkey" FOREIGN KEY ("instagramAccountId") REFERENCES "InstagramAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IgNudgeDelivery" ADD CONSTRAINT "IgNudgeDelivery_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "IgConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
