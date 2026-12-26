from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('api', '0032_user_roles'),
    ]

    operations = [
        migrations.AddField(
            model_name='embedsession',
            name='colours',
            field=models.PositiveSmallIntegerField(blank=True, default=None, null=True),
        ),
    ]
