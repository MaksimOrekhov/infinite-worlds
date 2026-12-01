ALTER TABLE `turns` ADD `failure_detail` text CHECK (
  `failure_detail` IS NULL OR (
    `status` = 'failed' AND COALESCE(CASE `failure_code`
      WHEN 'rejected' THEN `failure_detail` IN ('action_rejected', 'unsupported_campaign', 'turn_limit')
      WHEN 'temporary' THEN `failure_detail` IN ('invalid_provider_response', 'temporary', 'storage_unavailable')
      WHEN 'interrupted' THEN `failure_detail` = 'interrupted'
    END, 0)
  )
);
